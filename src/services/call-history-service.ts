// PARITY_SPEC: docs/feature-parity/arko-call-and-call-hub-presence.md
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import type {
  ArkmeCallDetail,
  ArkmeCallPresenceBatch,
  ArkmeCallShareLink,
  ArkmeCallShareViewers,
  ArkmeCallHistoryItem,
  ArkmeCallHistoryOptions,
  ArkmeCallHistoryPage,
  ArkmeCallMediaType,
  ArkmeCallParticipant,
  ArkmeCallRecentContact,
  ArkmeCallSummaryRetryResult,
  ArkmeCallSummaryStatus,
  ArkmeCallTranscriptSegment,
  ArkmeCallVideoPerspective,
  ArkmeCallVideoRecord,
} from '../types.js'
import {
  ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS,
  ARKME_PRESENCE_BATCH_CHUNK_SIZE,
  isArkmePresenceDisplayModeActive,
  parseArkmeCounterpartPresence,
} from '../presence.js'
import { ArkmePluginError, ServiceRuntime, clippedText, objectValue, stringValue } from './service.js'
import { ProfileService } from './profile-service.js'
import type { MediaService } from './media-service.js'
import type { SourceService } from './source-service.js'
import { callRecordRoomId, callRecordSource, callSummaryNeedsDetail, callSummaryUserIds, projectCallRecord, renderCallRecordSummary } from '../call-record-presentation.js'
import type { ArkmeTimelineItem } from '../types.js'

interface ArkmeCallRefPayload {
  version: 1
  userId: number
  roomId: string
  stableId: string
  issuedAtMillis: number
}

function listValue(value: unknown): unknown[] { return Array.isArray(value) ? value : [] }

function numberValue(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function booleanValue(value: unknown): boolean { return value === true }

function firstValue(source: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) return source[key]
  }
  return undefined
}

function firstString(source: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = stringValue(source[key]).trim()
    if (value !== '') return value
  }
  return ''
}

function firstNumber(source: Record<string, unknown>, keys: readonly string[]): number {
  for (const key of keys) {
    const value = numberValue(source[key])
    if (value !== 0) return value
  }
  return 0
}

function epochMillis(value: unknown): number {
  const raw = numberValue(value)
  if (raw <= 0) return 0
  return raw < 10_000_000_000 ? Math.trunc(raw * 1000) : Math.trunc(raw)
}

function firstEpochMillis(source: Record<string, unknown>, keys: readonly string[]): number {
  for (const key of keys) {
    const value = epochMillis(source[key])
    if (value > 0) return value
  }
  return 0
}

function numberList(value: unknown): number[] {
  return listValue(value)
    .map(item => Math.trunc(numberValue(item)))
    .filter(item => Number.isSafeInteger(item) && item > 0)
}

function callMediaType(value: unknown): ArkmeCallMediaType {
  if (value === 0 || value === '0') return 'audio'
  if (value === 1 || value === '1') return 'video'
  const text = stringValue(value).trim().toLowerCase()
  if (text === 'audio' || text === 'voice') return 'audio'
  if (text === 'video') return 'video'
  return 'unknown'
}

function summaryStatus(value: unknown): ArkmeCallSummaryStatus {
  switch (stringValue(value).trim().toLowerCase()) {
    case 'pending':
    case 'processing':
    case 'generating':
      return 'pending'
    case 'done':
    case 'success':
    case 'finished':
      return 'done'
    case 'failed':
    case 'error':
      return 'failed'
    default:
      return 'idle'
  }
}

function resultLabel(result: string, acceptedAtMillis: number, durationSeconds: number): string {
  const normalized = result.trim().toLowerCase()
  if (['normalend', 'normal_end', 'completed', 'success'].includes(normalized)) return '已接通'
  if (['cancel', 'canceled', 'cancelled'].includes(normalized)) return '已取消'
  if (['reject', 'rejected'].includes(normalized)) return '已拒绝'
  if (['timeout', 'noanswer', 'no_answer', 'offline', 'missed'].includes(normalized)) return '未接通'
  if (acceptedAtMillis > 0 || durationSeconds > 0) return '已接通'
  return result.trim() === '' ? '未知状态' : result.trim()
}

function safeSummary(raw: string): string {
  const text = raw.trim()
  if (text === '' || text.includes('{{')) return ''
  return clippedText(text, 800)
}

function safeMediaUrl(value: unknown): string {
  const text = stringValue(value).trim()
  if (text === '') return ''
  if (text.startsWith('/') && !text.startsWith('//') && !text.includes('\\')) return text
  try {
    const url = new URL(text)
    if (url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'blob:') return url.toString()
  } catch {
    return ''
  }
  return ''
}

function firstSafeMediaUrl(source: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = safeMediaUrl(source[key])
    if (value !== '') return value
  }
  return ''
}

function videoRecordCandidateObjects(raw: Record<string, unknown>): Record<string, unknown>[] {
  const directKeys = [
    'video_record', 'videoRecord', 'video_recording', 'videoRecording',
    'recording', 'media_record', 'mediaRecord', 'call_video', 'callVideo', 'video',
  ]
  const arrayKeys = [
    'video_records', 'videoRecords', 'video_clips', 'videoClips',
    'videos', 'recordings', 'media_records', 'mediaRecords',
  ]
  const values: Record<string, unknown>[] = [raw]
  for (const key of directKeys) {
    const item = objectValue(raw[key])
    if (Object.keys(item).length > 0) values.push(item)
  }
  for (const key of arrayKeys) {
    for (const item of listValue(raw[key])) {
      const value = objectValue(item)
      if (Object.keys(value).length > 0) values.push(value)
    }
  }
  return values
}

function perspectiveFromText(value: string): ArkmeCallVideoPerspective['perspective'] {
  const text = value.trim().toLowerCase()
  if (['self', 'local', 'mine', 'me', 'current_user', 'currentuser', 'my'].includes(text)) return 'self'
  if (['peer', 'remote', 'other', 'opposite', 'callee', 'caller'].includes(text)) return 'peer'
  if (['main', 'primary', 'host'].includes(text)) return 'main'
  return 'unknown'
}

function perspectiveFromItem(item: Record<string, unknown>, viewerUserId: number): ArkmeCallVideoPerspective['perspective'] {
  const userId = Math.trunc(firstNumber(item, ['user_id', 'userId', 'owner_user_id', 'ownerUserId', 'view_user_id', 'viewUserId']))
  if (userId > 0) return userId === viewerUserId ? 'self' : 'peer'
  const text = firstString(item, ['perspective', 'view', 'viewType', 'view_type', 'viewpoint', 'role', 'stream_type', 'streamType'])
  return perspectiveFromText(text)
}

function pushVideoPerspective(
  target: ArkmeCallVideoPerspective[],
  perspective: ArkmeCallVideoPerspective['perspective'],
  videoUrl: string,
  posterUrl: string,
  label: string,
): void {
  if (videoUrl === '' && posterUrl === '') return
  const duplicate = target.some(item => item.videoUrl === videoUrl && item.posterUrl === posterUrl && videoUrl !== '')
  if (duplicate) return
  target.push({
    perspective,
    ...(label.trim() === '' ? {} : { label: label.trim() }),
    ...(videoUrl === '' ? {} : { videoUrl }),
    ...(posterUrl === '' ? {} : { posterUrl }),
  })
}

function videoPerspectiveFromItem(item: Record<string, unknown>, viewerUserId: number): ArkmeCallVideoPerspective | undefined {
  const videoUrl = firstSafeMediaUrl(item, [
    'video_url', 'videoUrl', 'url', 'record_url', 'recordUrl',
    'download_url', 'downloadUrl', 'play_url', 'playUrl',
    'media_url', 'mediaUrl', 'signed_url', 'signedUrl',
  ])
  const posterUrl = firstSafeMediaUrl(item, [
    'poster_url', 'posterUrl', 'preview_url', 'previewUrl',
    'cover_url', 'coverUrl', 'thumbnail_url', 'thumbnailUrl',
    'snapshot_url', 'snapshotUrl', 'image_url', 'imageUrl',
  ])
  if (videoUrl === '' && posterUrl === '') return undefined
  const userId = Math.trunc(firstNumber(item, ['user_id', 'userId', 'owner_user_id', 'ownerUserId', 'view_user_id', 'viewUserId']))
  return {
    ...(userId > 0 ? { userId } : {}),
    perspective: perspectiveFromItem(item, viewerUserId),
    ...(firstString(item, ['label', 'display_name', 'displayName', 'name']) === '' ? {} : {
      label: firstString(item, ['label', 'display_name', 'displayName', 'name']),
    }),
    ...(videoUrl === '' ? {} : { videoUrl }),
    ...(posterUrl === '' ? {} : { posterUrl }),
  }
}

function callVideoRecord(raw: Record<string, unknown>, mediaType: ArkmeCallMediaType, viewerUserId: number): ArkmeCallVideoRecord | undefined {
  if (mediaType !== 'video') return undefined
  const perspectives: ArkmeCallVideoPerspective[] = []
  pushVideoPerspective(
    perspectives,
    'self',
    firstSafeMediaUrl(raw, ['self_video_url', 'selfVideoUrl', 'local_video_url', 'localVideoUrl', 'my_video_url', 'myVideoUrl']),
    firstSafeMediaUrl(raw, ['self_poster_url', 'selfPosterUrl', 'local_poster_url', 'localPosterUrl', 'my_poster_url', 'myPosterUrl']),
    '你的视角',
  )
  pushVideoPerspective(
    perspectives,
    'peer',
    firstSafeMediaUrl(raw, ['peer_video_url', 'peerVideoUrl', 'remote_video_url', 'remoteVideoUrl', 'other_video_url', 'otherVideoUrl']),
    firstSafeMediaUrl(raw, ['peer_poster_url', 'peerPosterUrl', 'remote_poster_url', 'remotePosterUrl', 'other_poster_url', 'otherPosterUrl']),
    '对方视角',
  )
  pushVideoPerspective(
    perspectives,
    'main',
    firstSafeMediaUrl(raw, ['main_video_url', 'mainVideoUrl', 'primary_video_url', 'primaryVideoUrl']),
    firstSafeMediaUrl(raw, ['main_poster_url', 'mainPosterUrl', 'primary_poster_url', 'primaryPosterUrl']),
    '主视角',
  )
  pushVideoPerspective(
    perspectives,
    'peer',
    firstSafeMediaUrl(raw, ['inset_video_url', 'insetVideoUrl', 'secondary_video_url', 'secondaryVideoUrl']),
    firstSafeMediaUrl(raw, ['inset_poster_url', 'insetPosterUrl', 'secondary_poster_url', 'secondaryPosterUrl']),
    '对方视角',
  )
  for (const item of videoRecordCandidateObjects(raw)) {
    const perspective = videoPerspectiveFromItem(item, viewerUserId)
    if (perspective !== undefined) perspectives.push(perspective)
  }
  const unique = perspectives.filter((item, index) => perspectives.findIndex(candidate =>
    candidate.videoUrl === item.videoUrl && candidate.posterUrl === item.posterUrl && candidate.perspective === item.perspective
  ) === index)
  const firstPlayable = unique.find(item => item.videoUrl !== undefined) ?? unique.find(item => item.posterUrl !== undefined)
  if (firstPlayable !== undefined) return {
    available: true,
    source: 'real',
    ...(firstPlayable.videoUrl === undefined ? {} : { videoUrl: firstPlayable.videoUrl }),
    ...(firstPlayable.posterUrl === undefined ? {} : { posterUrl: firstPlayable.posterUrl }),
    perspectives: unique.slice(0, 4),
  }
  return undefined
}

function durationSeconds(acceptedAtMillis: number, startedAtMillis: number, endedAtMillis: number): number {
  const start = acceptedAtMillis > 0 ? acceptedAtMillis : startedAtMillis
  if (start <= 0 || endedAtMillis <= start) return 0
  return Math.max(0, Math.round((endedAtMillis - start) / 1000))
}

function encodeJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
}

function decodeJson(value: string): unknown {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
}

export class CallHistoryService {
  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly profile: ProfileService,
    private readonly media?: Pick<MediaService, 'forwardContentBlocks'>,
    private readonly source?: Pick<SourceService, 'privateRemarksByUserIds'>,
  ) {}

  async listCallHistory(options: ArkmeCallHistoryOptions & { startAtMillis?: number; endAtMillis?: number } = {}, signal?: AbortSignal): Promise<ArkmeCallHistoryPage> {
    const session = await this.runtime.requireSession()
    const limit = this.normalizedLimit(options.limit)
    const cursor = options.cursor?.trim() ?? ''
    const body: Record<string, unknown> = { limit }
    if (options.startAtMillis !== undefined || options.endAtMillis !== undefined) {
      if (!Number.isSafeInteger(options.startAtMillis) || !Number.isSafeInteger(options.endAtMillis)
        || options.startAtMillis! <= 0 || options.endAtMillis! <= options.startAtMillis!
        || options.endAtMillis! - options.startAtMillis! > 94 * 86_400_000) throw new ArkmePluginError('call-range-invalid', '通话日期范围无效', false)
      body.start_at = options.startAtMillis; body.end_at = options.endAtMillis; body.direction = 'desc'
    }
    if (cursor !== '') body.cursor = cursor
    const scope = this.runtime.requestScope(session.userId)
    const raw = await this.runtime.authenticatedDataPost<Record<string, unknown>>(
      '/api/v1/call/history-aggregate',
      body,
      session,
      signal,
      {
        scope,
        key: `call-history:${String(limit)}:${cursor}:${options.startAtMillis ?? ''}:${options.endAtMillis ?? ''}`,
        cacheMs: 2_000,
        failureCooldownMs: 2_000,
      },
    )
    const rawItems = this.historyItems(raw)
    const items = await Promise.all(rawItems
      .map(async item => await this.normalizeHistoryItem(item, session.userId)))
    const validItems = items.filter((item): item is ArkmeCallHistoryItem => item !== undefined)
    await this.attachPeerPresentation(validItems, session, signal)
    // Resolve templates after profile/remark enrichment, without a detail request per row.
    items.forEach((item, index) => {
      if (item === undefined) return
      const source = rawItems[index]!
      const record = { ...source, ...objectValue(source.trtc ?? source.call ?? source.call_record) }
      const names = new Map<number, string>()
      for (const [id, name] of Object.entries(objectValue(record.participant_display_names ?? record.participantDisplayNames))) {
        if (Number(id) > 0 && typeof name === 'string' && name.trim()) names.set(Number(id), name.trim())
      }
      if (item.peerUserId !== undefined && !/^Arkme 用户 \d+$/.test(item.peerDisplayName)) {
        names.set(item.peerUserId, item.peerDisplayName)
      }
      const summary = safeSummary(renderCallRecordSummary(record, session.userId, names))
      if (item.summaryStatus === 'done' && callSummaryNeedsDetail(record)) item.summaryNeedsDetail = true
      // Retain searchable text; the UI suppresses this fallback until detail resolves.
      if (summary) item.summaryPreview = summary
    })
    const hasMore = booleanValue(raw.has_more ?? raw.hasMore)
    const nextCursor = firstString(raw, ['next_cursor', 'nextCursor', 'cursor'])
    const includeRecentContacts = options.includeRecentContacts !== false && cursor === ''
    const recentContacts = includeRecentContacts
      ? await this.recentContacts(raw, session, signal)
      : []
    return {
      items: validItems,
      ...(recentContacts.length === 0 ? {} : { recentContacts }),
      hasMore,
      ...(nextCursor === '' ? {} : { nextCursor }),
    }
  }

  /** The owner API still validates membership; a provenance locator grants no access. */
  async arrangementCallDetail(roomId: string, signal?: AbortSignal, source?: {startMillis?: number;quote: string}): Promise<ArkmeCallDetail> {
    const session = await this.runtime.requireSession()
    if (!roomId.trim() || roomId.length > 512) throw new ArkmePluginError('call-source-invalid', '通话来源无效', false, 400)
    return this.detailByRoomId(roomId, { version: 1, userId: session.userId, roomId, stableId: `trtc:${roomId}`, issuedAtMillis: Date.now() }, session, signal, true, source)
  }

  async privateTranscriptSource(callRef:string){const session=await this.runtime.requireSession(),call=await this.openCallRef(callRef,session.userId);return {kind:'call' as const,source_uid:call.roomId}}
  async validatePrivateTranscriptImport(callRef:string,target:import('../transcript-view-contract.js').TranscriptViewTarget,scope:string,id:string,signal?:AbortSignal){
    await this.privateTranscriptTarget(callRef,target)
    const detail=await this.callDetail(callRef,signal)
    const segment=detail.transcriptSegments.find(row=>row.segmentId===id)
    if(scope!==`call:${detail.stableId}`||!segment?.privateViewTarget||segment.privateViewTarget.kind!==target.kind||segment.privateViewTarget.source_uid!==target.source_uid||segment.privateViewTarget.segment_uid!==target.segment_uid)throw new ArkmePluginError('transcript-import-source-invalid','本机更正与所选通话片段不一致，原数据已保留',false,400)
  }
  async privateTranscriptTarget(callRef:string,target:import('../transcript-view-contract.js').TranscriptViewTarget) {
    const session=await this.runtime.requireSession(),call=await this.openCallRef(callRef,session.userId)
    if(target.kind!=='call'||target.source_uid!==call.roomId||!/^[a-f0-9]{64}$/.test(target.segment_uid))throw new ArkmePluginError('transcript-source-invalid','通话片段来源无效',false,400)
    return target
  }
  async excerptSource(callRef:string,segmentId:string):Promise<import('../record-excerpt.js').RecordExcerptSource> {
    const session=await this.runtime.requireSession(),target=await this.openCallRef(callRef,session.userId)
    if(!segmentId||segmentId.length>1024)throw new ArkmePluginError('excerpt-source-unavailable','通话缺少精确片段位置',false,404)
    return {kind:'call_segment',call_uid:target.roomId,segment_uid:segmentId}
  }

  async callDetail(callRef: string, signal?: AbortSignal): Promise<ArkmeCallDetail> {
    const session = await this.runtime.requireSession()
    const payload = await this.openCallRef(callRef, session.userId)
    return await this.detailByRoomId(payload.roomId, payload, session, signal)
  }

  async shareLink(callRef: string, signal?: AbortSignal): Promise<ArkmeCallShareLink> {
    const session = await this.runtime.requireSession()
    const payload = await this.openCallRef(callRef, session.userId)
    const data = await this.runtime.authenticatedWebrtcPost<Record<string, unknown>>(
      '/api/v1/trtc/call-detail-share/ensure', { room_id: payload.roomId }, session, signal,
      { scope: this.runtime.requestScope(session.userId), lane: 'write', service: 'webrtc' },
    )
    const shareRef = stringValue(data.share_ref)
    if (!/^[a-f0-9]{24}\.[a-f0-9]{64}$/.test(shareRef)) {
      throw new ArkmePluginError('call-share-invalid', '分享链接暂不可用，请重试', true, 502)
    }
    const origin = this.runtime.config.environment === 'prod' ? 'https://jiwo.cc' : 'https://jotmo-app.senguo.me'
    return { url: `${origin}/share/call/${shareRef}` }
  }

  async shareViewers(callRef: string, cursor = '', signal?: AbortSignal): Promise<ArkmeCallShareViewers> {
    const session = await this.runtime.requireSession()
    const payload = await this.openCallRef(callRef, session.userId)
    const data = await this.runtime.authenticatedWebrtcPost<Record<string, unknown>>(
      '/api/v1/trtc/call-detail-share/viewers', { room_id: payload.roomId, cursor, limit: 20 }, session, signal,
      { scope: this.runtime.requestScope(session.userId), lane: 'interactive-read', service: 'webrtc' },
    )
    if (!Array.isArray(data.items) || typeof data.next_cursor !== 'string') {
      throw new ArkmePluginError('call-viewers-invalid', '查看记录暂不可用，请重试', true, 502)
    }
    const items = data.items.map(value => {
      const row = objectValue(value)
      const viewId = stringValue(row.view_id)
      const userId = numberValue(row.user_id)
      const viewedAtMillis = numberValue(row.viewed_at_ms)
      if (!/^[a-f0-9]{24}$/.test(viewId) || !Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(viewedAtMillis) || viewedAtMillis <= 0) {
        throw new ArkmePluginError('call-viewers-invalid', '查看记录暂不可用，请重试', true, 502)
      }
      return { viewId, userId, viewedAtMillis, displayName: stringValue(row.display_name).trim() || '即我用户' }
    })
    const profiles = await this.profile.publicProfilesByUserIds(items.map(item => item.userId), session, signal).catch(() => new Map())
    const viewers = await Promise.all(items.map(async item => ({
      ...item,
      ...(profiles.get(item.userId)?.avatarUrl === undefined ? {} : { avatarRef: await this.profile.sealProfileImageRef(session.userId, item.userId) }),
    })))
    return { items: viewers, nextCursor: data.next_cursor }
  }

  async timelineCallRecord(raw: unknown, userId: number): Promise<ArkmeTimelineItem['callRecord']> {
    const presentation = projectCallRecord(raw, userId)
    const source = callRecordSource(raw)
    if (!presentation || !source) return presentation
    const roomId = callRecordRoomId(raw)
    if (roomId === '') return presentation
    const startedAtMillis = firstEpochMillis(source, ['st', 'start_time', 'startTime', 'call_start_time', 'callStartTime'])
    const rawDuration = firstValue(source, ['du', 'duration', 'duration_sec', 'durationSec'])
    return {
      ...presentation,
      direction: firstNumber(source, ['cr', 'caller_id', 'callerId', 'caller_user_id', 'callerUserId']) === userId ? 'outgoing' : 'incoming',
      stableId: await this.publicStableId(`trtc:${roomId}`),
      callRef: await this.sealCallRef({ version: 1, userId, roomId, stableId: `trtc:${roomId}`, issuedAtMillis: Date.now() }),
      ...(startedAtMillis > 0 ? { startedAtMillis } : {}),
      ...(rawDuration === undefined ? {} : { durationSeconds: Math.max(0, Math.trunc(numberValue(rawDuration))) }),
    }
  }

  async retryCallSummary(callRef: string, signal?: AbortSignal): Promise<ArkmeCallSummaryRetryResult> {
    const session = await this.runtime.requireSession()
    const payload = await this.openCallRef(callRef, session.userId)
    await this.runtime.authenticatedWebrtcPost<Record<string, unknown>>(
      '/api/v1/trtc/retry-call-summary',
      { room_id: payload.roomId },
      session,
      signal,
      {
        scope: this.runtime.requestScope(session.userId),
        lane: 'write',
        service: 'webrtc',
        failureCooldownMs: 2_000,
      },
    )
    return { status: 'submitted', detail: await this.detailByRoomId(payload.roomId, payload, session, signal, true) }
  }

  private normalizedLimit(value: number | undefined): number {
    const raw = value === undefined ? 20 : Math.trunc(value)
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      throw new ArkmePluginError('call-history-limit-invalid', '通话记录数量参数无效', false, 400)
    }
    return Math.min(50, raw)
  }

  private historyItems(raw: Record<string, unknown>): Record<string, unknown>[] {
    const values = firstValue(raw, ['items', 'records', 'histories', 'call_history_items'])
    return listValue(values).map(item => objectValue(item))
  }

  private async normalizeHistoryItem(
    raw: Record<string, unknown>,
    viewerUserId: number,
  ): Promise<ArkmeCallHistoryItem | undefined> {
    const trtc = objectValue(raw.trtc ?? raw.call ?? raw.call_record)
    const item = { ...raw, ...trtc }
    const roomId = firstString(item, ['room_id', 'roomId'])
    if (roomId === '') return undefined
    const stableId = firstString(raw, ['stable_id', 'stableId']) || `trtc:${roomId}`
    const startedAtMillis = firstEpochMillis(item, ['started_at_millis', 'startedAtMillis', 'start_time', 'startTime', 'create_at', 'createAt'])
    const acceptedAtMillis = firstEpochMillis(item, ['accepted_at_millis', 'acceptedAtMillis', 'accept_time', 'acceptTime'])
    const endedAtMillis = firstEpochMillis(item, ['ended_at_millis', 'endedAtMillis', 'end_time', 'endTime'])
    const duration = durationSeconds(acceptedAtMillis, startedAtMillis, endedAtMillis)
    const callResult = firstString(item, ['call_result', 'callResult', 'result'])
    const callerUserId = Math.trunc(firstNumber(item, ['caller_user_id', 'callerUserId']))
    const calleeUserIds = numberList(item.callee_user_ids ?? item.calleeUserIds)
    const connectedUserIds = numberList(item.connected_user_ids ?? item.connectedUserIds)
    const peerUserId = this.resolvePeerUserId(viewerUserId, callerUserId, calleeUserIds, connectedUserIds, item)
    const summaryUpdatedAtMillis = firstEpochMillis(item, [
      'call_summary_updated_at', 'callSummaryUpdatedAt', 'summary_updated_at', 'summaryUpdatedAt',
    ])
    const displayName = firstString(item, [
      'peer_display_name', 'peerDisplayName', 'display_name', 'displayName', 'name', 'nickname',
    ]) || (peerUserId > 0 ? `Arkme 用户 ${String(peerUserId)}` : 'Arkme 用户')
    const callRef = await this.sealCallRef({
        version: 1,
        userId: viewerUserId,
        roomId,
        stableId,
        issuedAtMillis: Date.now(),
      })
    return {
      callRef,
      stableId: await this.publicStableId(stableId),
      peerDisplayName: displayName,
      connectedUserIds: [...new Set([...connectedUserIds, ...(acceptedAtMillis > 0 && callerUserId > 0 ? [callerUserId] : [])])],
      ...(peerUserId > 0 ? { peerUserId } : {}),
      mediaType: callMediaType(firstValue(item, ['call_media_type', 'callMediaType', 'media_type', 'mediaType'])),
      startedAtMillis,
      acceptedAtMillis,
      endedAtMillis,
      durationSeconds: duration,
      callResult,
      resultLabel: resultLabel(callResult, acceptedAtMillis, duration),
      summaryStatus: summaryStatus(firstValue(item, ['call_summary_status', 'callSummaryStatus', 'summary_status', 'summaryStatus'])),
      ...(summaryUpdatedAtMillis > 0 ? { summaryUpdatedAtMillis } : {}),
      canOpenDetail: true,
      canRedial: peerUserId > 0,
      ...(firstString(item, ['chat_session_uid', 'chatSessionUid', 'resolved_chat_session_uid', 'resolvedChatSessionUid']) === ''
        ? {}
        : { chatSessionUid: firstString(item, ['chat_session_uid', 'chatSessionUid', 'resolved_chat_session_uid', 'resolvedChatSessionUid']) }),
      ...(Math.trunc(firstNumber(item, ['shared_topic_id', 'sharedTopicId', 'resolved_shared_topic_id', 'resolvedSharedTopicId'])) > 0
        ? { sharedTopicId: Math.trunc(firstNumber(item, ['shared_topic_id', 'sharedTopicId', 'resolved_shared_topic_id', 'resolvedSharedTopicId'])) }
        : {}),
    }
  }

  private resolvePeerUserId(
    viewerUserId: number,
    callerUserId: number,
    calleeUserIds: readonly number[],
    connectedUserIds: readonly number[],
    item: Record<string, unknown>,
  ): number {
    const direct = Math.trunc(firstNumber(item, ['peer_user_id', 'peerUserId', 'user_id', 'userId']))
    if (direct > 0 && direct !== viewerUserId) return direct
    if (callerUserId > 0 && callerUserId !== viewerUserId) return callerUserId
    return [...calleeUserIds, ...connectedUserIds].find(userId => userId > 0 && userId !== viewerUserId) ?? 0
  }

  private async recentContacts(
    raw: Record<string, unknown>,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<ArkmeCallRecentContact[]> {
    const rawContacts = listValue(firstValue(raw, ['recent_contacts', 'recentContacts']))
    if (rawContacts.length > 0) {
      const contacts = rawContacts.map(item => this.recentContactFromRaw(objectValue(item)))
        .filter((item): item is ArkmeCallRecentContact => item !== undefined)
      if (contacts.length > 0) return await this.attachRecentContactPresentation(contacts, session, signal)
    }
    try {
      const data = await this.runtime.authenticatedWebrtcPost<Record<string, unknown>>(
        '/api/v1/trtc/recent-call-contacts',
        {},
        session,
        signal,
        {
          scope: this.runtime.requestScope(session.userId),
          lane: 'interactive-read',
          service: 'webrtc',
          key: 'recent-call-contacts',
          cacheMs: 5_000,
          failureCooldownMs: 5_000,
        },
      )
      const ids = numberList(data.contact_user_ids ?? data.contactUserIds)
        .filter(userId => userId !== session.userId)
        .slice(0, 20)
      if (ids.length === 0) return []
      const contacts = ids.map(userId => ({ userId, displayName: `Arkme 用户 ${String(userId)}` }))
      return await this.attachRecentContactPresentation(contacts, session, signal)
    } catch {
      return []
    }
  }

  private async attachPeerPresentation(
    items: ArkmeCallHistoryItem[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<void> {
    const ids = [...new Set(items.flatMap(item => item.peerUserId === undefined ? [] : [item.peerUserId]))]
    if (ids.length === 0) return
    const [profiles, remarks] = await Promise.all([
      this.profile.publicProfileSummariesByUserIds(ids, session, signal).catch(() => new Map()),
      this.source?.privateRemarksByUserIds(ids, signal === undefined ? {} : { signal })
        .catch(() => new Map<number, string>()) ?? Promise.resolve(new Map<number, string>()),
    ])
    await Promise.all(items.map(async item => {
      const peerUserId = item.peerUserId
      if (peerUserId === undefined) return
      const profile = profiles.get(peerUserId)
      const displayName = profile?.displayName?.trim() ?? ''
      const remark = remarks.get(peerUserId)?.trim() ?? ''
      if (remark !== '') {
        item.peerDisplayName = remark
      } else if (displayName !== '' && /^Arkme 用户 \d+$/.test(item.peerDisplayName.trim())) {
        item.peerDisplayName = displayName
      }
      if (peerUserId > 0 && peerUserId !== session.userId) {
        item.peerPresenceRef = await this.sealPresenceRef(session.userId, peerUserId)
      }
      if (profile?.avatarUrl === undefined) return
      item.peerAvatarRef = await this.profile.sealProfileImageRef(session.userId, peerUserId)
    }))
  }

  private async attachRecentContactPresentation(
    contacts: ArkmeCallRecentContact[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<ArkmeCallRecentContact[]> {
    const ids = [...new Set(contacts.map(contact => contact.userId).filter(userId => Number.isSafeInteger(userId) && userId > 0))]
    if (ids.length === 0) return contacts
    const [profiles, remarks] = await Promise.all([
      this.profile.publicProfileSummariesByUserIds(ids, session, signal).catch(() => new Map()),
      this.source?.privateRemarksByUserIds(ids, signal === undefined ? {} : { signal })
        .catch(() => new Map<number, string>()) ?? Promise.resolve(new Map<number, string>()),
    ])
    return await Promise.all(contacts.map(async contact => {
      const profile = profiles.get(contact.userId)
      const displayName = remarks.get(contact.userId)?.trim() || profile?.displayName?.trim()
        || contact.displayName.trim() || `Arkme 用户 ${String(contact.userId)}`
      const presenceRef = contact.userId > 0 && contact.userId !== session.userId
        ? await this.sealPresenceRef(session.userId, contact.userId)
        : undefined
      return { ...contact, displayName,
        ...(presenceRef === undefined ? {} : { presenceRef }),
        ...(profile?.avatarUrl === undefined ? {} : { avatarRef: await this.profile.sealProfileImageRef(session.userId, contact.userId) }) }
    }))
  }

  private recentContactFromRaw(raw: Record<string, unknown>): ArkmeCallRecentContact | undefined {
    const userId = Math.trunc(firstNumber(raw, ['user_id', 'userId', 'peer_user_id', 'peerUserId']))
    if (userId <= 0) return undefined
    const displayName = firstString(raw, ['display_name', 'displayName', 'peer_display_name', 'peerDisplayName', 'name'])
    const sharedTopicId = Math.trunc(firstNumber(raw, ['shared_topic_id', 'sharedTopicId']))
    return {
      userId,
      displayName: displayName || `Arkme 用户 ${String(userId)}`,
      ...(sharedTopicId > 0 ? { sharedTopicId } : {}),
    }
  }

  private async detailByRoomId(
    roomId: string,
    payload: ArkmeCallRefPayload,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
    bypassCache = false,
    source?: {startMillis?: number;quote: string},
  ): Promise<ArkmeCallDetail> {
    const raw = await this.runtime.authenticatedWebrtcPost<Record<string, unknown>>(
      '/api/v1/trtc/call-detail',
      { room_id: roomId },
      session,
      signal,
      {
        scope: this.runtime.requestScope(session.userId),
        lane: 'interactive-read',
        service: 'webrtc',
        key: `call-detail:${roomId}`,
        cacheMs: 2_000,
        failureCooldownMs: 2_000,
        ...(bypassCache ? { bypassCache: true } : {}),
      },
    )
    const startedAtMillis = firstEpochMillis(raw, ['started_at_millis', 'startedAtMillis', 'start_time', 'startTime', 'create_at', 'createAt'])
    const acceptedAtMillis = firstEpochMillis(raw, ['accepted_at_millis', 'acceptedAtMillis', 'accept_time', 'acceptTime'])
    const endedAtMillis = firstEpochMillis(raw, ['ended_at_millis', 'endedAtMillis', 'end_time', 'endTime'])
    const duration = durationSeconds(acceptedAtMillis, startedAtMillis, endedAtMillis)
    const callResult = firstString(raw, ['call_result', 'callResult', 'result'])
    const summaryUpdatedAtMillis = firstEpochMillis(raw, [
      'call_summary_updated_at', 'callSummaryUpdatedAt', 'summary_updated_at', 'summaryUpdatedAt',
    ])
    const mediaType = callMediaType(firstValue(raw, ['call_media_type', 'callMediaType', 'media_type', 'mediaType']))
    const videoRecord = callVideoRecord(raw, mediaType, session.userId)
    const allSegments = this.transcriptSegments(raw, startedAtMillis, session.userId)
    const sourceStart = source?.startMillis === undefined ? undefined : source.startMillis >= 100_000_000_000 ? Math.max(0,source.startMillis-startedAtMillis) : source.startMillis
    const matches = source ? allSegments.map((segment,index)=>({segment,index})).filter(({segment})=>!!source.quote.trim() && segment.text.includes(source.quote.trim()) && (sourceStart === undefined || segment.startMillis === sourceStart)) : []
    // Keep the existing bounded projection, but include a uniquely located source
    // even when it occurs beyond the initial 200 transcript segments.
    const firstSegment = matches.length === 1 ? Math.max(0,matches[0]!.index-5) : 0
    const transcriptSegments = allSegments.slice(firstSegment,firstSegment+200)
    const hangupUserId = callResult.toLowerCase().replace(/[_\s-]/g, '') === 'normalend'
      ? listValue(raw.member_actions).map(objectValue).reverse().find(action => firstString(action, ['action']).toLowerCase() === 'hangup' && firstNumber(action, ['user_id']) > 0)?.user_id
      : undefined
    const participantSeeds = this.participants(raw, session.userId)
    const userIds = [firstNumber(raw, ['caller_user_id', 'callerUserId']), ...numberList(raw.callee_user_ids ?? raw.calleeUserIds), ...numberList(raw.connected_user_ids ?? raw.connectedUserIds), ...transcriptSegments.map(segment => segment.speakerUserId ?? 0), numberValue(hangupUserId)]
    for (const userId of [...new Set(userIds)].filter(value => Number.isSafeInteger(value) && value > 0)) {
      if (!participantSeeds.some(participant => participant.userId === userId)) {
        participantSeeds.push({ userId, displayName: userId === session.userId ? '我' : '通话参与者', ...(userId === session.userId ? { isCurrentUser: true } : {}) })
      }
    }
    const seeds = participantSeeds.slice(0, 50)
    // A bound speaker can be a different person from the device's account.
    // Resolve their display name without adding them as a call endpoint.
    const summarySeeds = callSummaryUserIds(raw).filter(id => !seeds.some(participant => participant.userId === id))
      .slice(0, 50).map(userId => ({ userId, displayName: '' }))
    const presentations = await this.attachParticipantPresentation([...seeds, ...summarySeeds], session, signal)
    const participants = presentations.slice(0, seeds.length)
    const summaryNames = new Map(presentations.flatMap(participant => participant.userId && participant.displayName.trim()
      && !/^(Arkme 用户 \d+|通话参与者)$/.test(participant.displayName.trim())
      ? [[participant.userId, participant.displayName] as const] : []))
    const summaryText = safeSummary(renderCallRecordSummary(raw, session.userId, summaryNames))
    const hangupParticipant = participants.find(participant => participant.userId === numberValue(hangupUserId))
    return {
      callRef: await this.sealCallRef({ ...payload, issuedAtMillis: Date.now() }),
      stableId: await this.publicStableId(payload.stableId),
      title: firstString(raw, ['title', 'display_name', 'displayName', 'peer_display_name', 'peerDisplayName']) || '通话详情',
      mediaType,
      startedAtMillis,
      acceptedAtMillis,
      endedAtMillis,
      durationSeconds: duration,
      callResult,
      resultLabel: resultLabel(callResult, acceptedAtMillis, duration),
      summaryStatus: summaryStatus(firstValue(raw, ['call_summary_status', 'callSummaryStatus', 'summary_status', 'summaryStatus'])),
      ...(summaryText === '' ? {} : { summaryText }),
      ...(summaryUpdatedAtMillis > 0 ? { summaryUpdatedAtMillis } : {}),
      transcriptPending: booleanValue(raw.transcript_pending ?? raw.transcriptPending),
      transcriptFailed: booleanValue(raw.transcript_failed ?? raw.transcriptFailed),
      ...(videoRecord === undefined ? {} : { videoRecord }),
      participants,
      connectedUserIds: [...new Set([...numberList(raw.connected_user_ids ?? raw.connectedUserIds), ...(acceptedAtMillis > 0 && firstNumber(raw, ['caller_user_id', 'callerUserId']) > 0 ? [firstNumber(raw, ['caller_user_id', 'callerUserId'])] : [])])],
      ...(source ? {sourceQuoteState: matches.length === 1 ? 'exact' as const : matches.length > 1 ? 'ambiguous' as const : 'unlocated' as const} : {}),
      transcriptSegments: transcriptSegments.map(segment => {
        const speaker = participants.find(participant => participant.userId !== undefined && participant.userId === segment.speakerUserId)
        return speaker ? { ...segment, speakerDisplayName: speaker.displayName } : segment
      }),
      ...(hangupParticipant ? { hangupParticipant } : {}),
    }
  }

  private async attachParticipantPresentation(
    participants: ArkmeCallParticipant[],
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<ArkmeCallParticipant[]> {
    const ids = [...new Set(participants.flatMap(participant => participant.userId === undefined ? [] : [participant.userId]))]
    if (ids.length === 0) return participants
    const [profiles, remarks] = await Promise.all([
      this.profile.publicProfileSummariesByUserIds(ids, session, signal).catch(() => new Map()),
      this.source?.privateRemarksByUserIds(ids, signal === undefined ? {} : { signal })
        .catch(() => new Map<number, string>()) ?? Promise.resolve(new Map<number, string>()),
    ])
    return await Promise.all(participants.map(async participant => {
      const userId = participant.userId
      if (userId === undefined) return participant
      const profile = profiles.get(userId)
      const remark = userId === session.userId ? '' : remarks.get(userId)?.trim()
      return { ...participant, displayName: remark || profile?.displayName || participant.displayName,
        ...(profile?.avatarUrl === undefined ? {} : { avatarRef: await this.profile.sealProfileImageRef(session.userId, userId) }) }
    }))
  }

  private participants(raw: Record<string, unknown>, viewerUserId: number): ArkmeCallParticipant[] {
    const participants = listValue(firstValue(raw, ['participants', 'participant_profiles', 'participantProfiles']))
      .map((item): ArkmeCallParticipant | undefined => {
        const rawItem = objectValue(item)
        const userId = Math.trunc(firstNumber(rawItem, ['user_id', 'userId']))
        const displayName = firstString(rawItem, ['display_name', 'displayName', 'name', 'nick_name', 'nickName'])
        if (userId <= 0 && displayName === '') return undefined
        return {
          ...(userId > 0 ? { userId } : {}),
          displayName: displayName || `Arkme 用户 ${String(userId)}`,
          ...(userId > 0 && userId === viewerUserId ? { isCurrentUser: true } : {}),
        } satisfies ArkmeCallParticipant
      })
      .filter((item): item is ArkmeCallParticipant => item !== undefined)
    return participants.slice(0, 50)
  }

  private transcriptSegments(raw: Record<string, unknown>, startedAtMillis: number, viewerUserId: number): ArkmeCallTranscriptSegment[] {
    return listValue(firstValue(raw, ['segments', 'transcript_segments', 'room_transcript_segments']))
      .map((item, index) => {
        const rawItem = objectValue(item)
        const text = clippedText(firstString(rawItem, ['text', 'transcript', 'content']), 2_000)
        if (text === '') return undefined
        const sourceSegmentId=firstString(rawItem, ['segment_id', 'segmentId', 'id'])
        const segmentId = sourceSegmentId || `segment-${String(index + 1)}`
        const remoteAudioUrl = firstString(rawItem, ['audio_url', 'audioUrl'])
        const audioBlock = remoteAudioUrl ? this.media?.forwardContentBlocks([{ type: 2, name: '通话片段', download_url: remoteAudioUrl }], viewerUserId).find(block => block.kind === 'audio') : undefined
        const audioUrl = audioBlock ? `${this.runtime.config.routePath}/media?ref=${encodeURIComponent(audioBlock.mediaRef)}` : undefined
        const speakerUserId = Math.trunc(firstNumber(rawItem, ['speaker_user_id', 'speakerUserId', 'user_id', 'userId']))
        // start_ms/end_ms are absolute epoch milliseconds in the desktop contract;
        // older providers supply relative millisecond offsets. Never multiply offsets by 1000.
        const start = firstNumber(rawItem, ['start_ms', 'start_millis', 'startMillis', 'start_time_ms', 'startTimeMs'])
        const end = firstNumber(rawItem, ['end_ms', 'end_millis', 'endMillis', 'end_time_ms', 'endTimeMs'])
        const absoluteStart = start >= 100_000_000_000
        const absoluteEnd = end >= 100_000_000_000
        return {
          ...(rawItem.private_view_target && typeof rawItem.private_view_target === 'object' ? {privateViewTarget:rawItem.private_view_target as import('../transcript-view-contract.js').TranscriptViewTarget}:{}),
          ...(typeof rawItem.private_view_version === 'string' ? {privateViewVersion:rawItem.private_view_version}:{}),
          segmentId,
          ...(sourceSegmentId?{sourceSegmentId}:{}),
          ...(audioUrl ? { audioUrl } : {}),
          speakerDisplayName: firstString(rawItem, ['speaker_display_name', 'speakerDisplayName', 'speaker_name', 'speakerName'])
            || (speakerUserId > 0 ? `Arkme 用户 ${String(speakerUserId)}` : '说话人'),
          ...(speakerUserId > 0 ? { speakerUserId } : {}),
          text,
          startMillis: absoluteStart ? Math.max(0, start - startedAtMillis) : Math.max(0, start),
          endMillis: absoluteEnd ? Math.max(0, end - startedAtMillis) : Math.max(0, end),
          ...(absoluteStart ? { spokenAtMillis: start } : {}),
        } satisfies ArkmeCallTranscriptSegment
      })
      .filter((item): item is ArkmeCallTranscriptSegment => item !== undefined)
      .sort((left, right) => left.startMillis - right.startMillis)
  }

  private async sealCallRef(payload: ArkmeCallRefPayload): Promise<string> {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', await this.callRefKey(), iv)
    const encrypted = Buffer.concat([cipher.update(encodeJson(payload), 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    return `arkme-call-v1.${iv.toString('base64url')}.${encrypted.toString('base64url')}.${tag.toString('base64url')}`
  }

  private async publicStableId(stableId: string): Promise<string> {
    const signature = createHmac('sha256', await this.runtime.stateStore.uniqueCode())
      .update(stableId)
      .digest('base64url')
    return `call-${signature.slice(0, 16)}`
  }

  async soundExcerptSelection(callRef:string,segmentIds:string[]):Promise<import('../world-sound-contract.js').WorldSoundOwnerSelection>{
    const session=await this.runtime.requireSession(),call=await this.openCallRef(callRef,session.userId)
    if(!Array.isArray(segmentIds)||!segmentIds.length||segmentIds.length>150||new Set(segmentIds).size!==segmentIds.length||segmentIds.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)))throw new ArkmePluginError('world-sound-call-unavailable','通话选段暂不支持公开声音，请刷新通话详情后重试',false,409)
    return {source:'call',session_id:call.roomId,segments:segmentIds}
  }

  private async openCallRef(callRef: string, expectedUserId: number): Promise<ArkmeCallRefPayload> {
    const parts = callRef.trim().split('.')
    if (parts.length !== 4 || parts[0] !== 'arkme-call-v1') {
      throw new ArkmePluginError('call-ref-invalid', '通话记录引用无效，请重新查询通话记录', false, 400)
    }
    let payload: unknown
    try {
      const iv = Buffer.from(parts[1] ?? '', 'base64url')
      const encrypted = Buffer.from(parts[2] ?? '', 'base64url')
      const tag = Buffer.from(parts[3] ?? '', 'base64url')
      const decipher = createDecipheriv('aes-256-gcm', await this.callRefKey(), iv)
      decipher.setAuthTag(tag)
      const encoded = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
      payload = decodeJson(encoded)
    } catch (error) {
      throw new ArkmePluginError('call-ref-invalid', '通话记录引用无效，请重新查询通话记录', false, 400, { cause: error })
    }
    const value = objectValue(payload)
    const parsed = {
      version: numberValue(value.version),
      userId: numberValue(value.userId),
      roomId: stringValue(value.roomId).trim(),
      stableId: stringValue(value.stableId).trim(),
      issuedAtMillis: numberValue(value.issuedAtMillis),
    }
    if (parsed.version !== 1 || parsed.userId !== expectedUserId || parsed.roomId === '' || parsed.stableId === '') {
      throw new ArkmePluginError('call-ref-invalid', '通话记录引用无效，请重新查询通话记录', false, 400)
    }
    return parsed as ArkmeCallRefPayload
  }

  /**
   * Ephemeral call-hub contact online/reachability lookup via POST /api/v1/chats/presence/batch-get.
   * Accepts opaque account-bound presenceRefs only (never raw user_id from renderer), chunks <=100,
   * respects display_mode=off and viewer privacy reciprocity, and never persists to SQLite.
   */
  async callsPresenceBatch(
    presenceRefs: readonly string[],
    signal?: AbortSignal,
  ): Promise<ArkmeCallPresenceBatch> {
    signal?.throwIfAborted()
    const session = await this.runtime.requireSession()
    if (!Array.isArray(presenceRefs) || presenceRefs.length < 1 || presenceRefs.length > ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS) {
      throw new ArkmePluginError(
        'call-presence-invalid',
        `每次需要 1 至 ${String(ARKME_GROUP_MEMBER_PRESENCE_MAX_TARGETS)} 个联系人状态引用`,
        false,
        400,
      )
    }
    const uniqueRefs: string[] = []
    const seen = new Set<string>()
    for (const ref of presenceRefs) {
      if (typeof ref !== 'string' || ref.trim() === '') {
        throw new ArkmePluginError('call-presence-invalid', '联系人状态引用无效', false, 400)
      }
      if (!seen.has(ref)) {
        seen.add(ref)
        uniqueRefs.push(ref)
      }
    }
    const refsByUserId = new Map<number, string[]>()
    const orderedUserIds: number[] = []
    const invalidRefs: string[] = []
    let firstInvalidError: unknown
    for (const ref of uniqueRefs) {
      signal?.throwIfAborted()
      let targetUserId: number
      try {
        targetUserId = await this.openPresenceRef(ref, session.userId)
      } catch (error) {
        if (firstInvalidError === undefined) firstInvalidError = error
        invalidRefs.push(ref)
        continue
      }
      if (!Number.isSafeInteger(targetUserId) || targetUserId <= 0 || targetUserId === session.userId) continue
      const existing = refsByUserId.get(targetUserId)
      if (existing === undefined) {
        refsByUserId.set(targetUserId, [ref])
        orderedUserIds.push(targetUserId)
      } else {
        existing.push(ref)
      }
    }
    if (orderedUserIds.length === 0) {
      if (invalidRefs.length > 0 && firstInvalidError !== undefined) throw firstInvalidError
      return { displayMode: 'full', items: {}, failedRefs: [] }
    }
    const items: ArkmeCallPresenceBatch['items'] = {}
    const failedRefs: string[] = [...invalidRefs]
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
          { user_ids: chunkUserIds },
          session,
          signal,
          {
            lane: 'background-read',
            key: `calls:presence:${String(session.userId)}:${String(offset)}`,
            failureCooldownMs: 2_000,
            bypassCache: true,
            bypassInFlight: true,
          },
        )
        signal?.throwIfAborted()
        succeededChunks += 1
        const displayMode = stringValue(data.display_mode).trim() || 'full'
        resolvedDisplayMode = displayMode
        if (!isArkmePresenceDisplayModeActive(displayMode)) {
          return { displayMode, items: {}, failedRefs: [] }
        }
        for (const rawItem of listValue(data.items)) {
          const entry = objectValue(rawItem)
          const uid = Math.trunc(numberValue(entry.user_id))
          if (!Number.isSafeInteger(uid) || uid <= 0) continue
          const parsed = parseArkmeCounterpartPresence(entry)
          if (parsed === undefined || (parsed.tier !== 'online' && parsed.tier !== 'push_reachable')) continue
          for (const ref of refsByUserId.get(uid) ?? []) {
            items[ref] = parsed
          }
        }
      } catch (error) {
        if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
        if (error instanceof ArkmePluginError && (error.upstreamStatus === 401 || error.upstreamStatus === 403 || error.code === 'auth-required')) {
          throw error
        }
        if (firstError === undefined) firstError = error
        failedRefs.push(...chunkRefs)
      }
    }
    if (succeededChunks === 0 && firstError !== undefined) throw firstError
    return { displayMode: resolvedDisplayMode, items, failedRefs }
  }

  private async sealPresenceRef(viewerUserId: number, targetUserId: number): Promise<string> {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', await this.presenceRefKey(), iv)
    const encrypted = Buffer.concat([
      cipher.update(encodeJson({ version: 1, viewerUserId, targetUserId }), 'utf8'),
      cipher.final(),
    ])
    const tag = cipher.getAuthTag()
    return `arkme-call-presence-v1.${iv.toString('base64url')}.${encrypted.toString('base64url')}.${tag.toString('base64url')}`
  }

  private async openPresenceRef(presenceRef: string, expectedViewerUserId: number): Promise<number> {
    const parts = presenceRef.trim().split('.')
    if (parts.length !== 4 || parts[0] !== 'arkme-call-presence-v1') {
      throw new ArkmePluginError('call-presence-ref-invalid', '联系人状态引用无效', false, 400)
    }
    let payload: unknown
    try {
      const iv = Buffer.from(parts[1] ?? '', 'base64url')
      const encrypted = Buffer.from(parts[2] ?? '', 'base64url')
      const tag = Buffer.from(parts[3] ?? '', 'base64url')
      const decipher = createDecipheriv('aes-256-gcm', await this.presenceRefKey(), iv)
      decipher.setAuthTag(tag)
      payload = decodeJson(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8'))
    } catch (error) {
      throw new ArkmePluginError('call-presence-ref-invalid', '联系人状态引用无效', false, 400, { cause: error })
    }
    const value = objectValue(payload)
    const version = numberValue(value.version)
    const viewerUserId = Math.trunc(numberValue(value.viewerUserId))
    const targetUserId = Math.trunc(numberValue(value.targetUserId))
    if (version !== 1 || viewerUserId !== expectedViewerUserId || !Number.isSafeInteger(targetUserId) || targetUserId <= 0) {
      throw new ArkmePluginError('call-presence-ref-invalid', '联系人状态引用无效', false, 400)
    }
    return targetUserId
  }

  private async presenceRefKey(): Promise<Buffer> {
    return createHash('sha256')
      .update(await this.runtime.stateStore.uniqueCode())
      .update('\0arkme-call-presence-ref-v1')
      .digest()
  }

  private async callRefKey(): Promise<Buffer> {
    return createHash('sha256')
      .update(await this.runtime.stateStore.uniqueCode())
      .update('\0arkme-call-ref-v1')
      .digest()
  }
}
