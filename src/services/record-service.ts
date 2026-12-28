import { isBackendRouteUnavailable } from './service-error.js'
import { readTopicMetadata } from './topic-metadata.js'
import { thoughtReplyFromWire } from '../thought-reply.js'
import { readRecordExcerpt, recordExcerptPresentation, type RecordExcerpt } from '../record-excerpt.js'
import { projectForwardRecordsPreview, projectForwardRecordsWithAvatars } from '../forward-records-presentation.js'
import type { ProfileService } from './profile-service.js'
import { projectedMessageQuote, readMessageQuote, type ArkmeMessageQuote } from '../message-quote.js'
import type { SelfRoleService } from './self-role-service.js'
import { selfRoleSnapshotFromCloud } from '../self-role-sync-store.js'
import type { ResolvedMentions } from './mention-metadata-codec.js'
import { prepareRecordReeditMentions, recordReeditMentionMetadata, recordReeditMentionProjection, type NewMentionResolver } from './record-reedit-mentions.js'
import { recordManualEditFact } from '../record-edit-history.js'
import { currentProfileRecordSnapshot, recordSenderSnapshot } from '../record-sender-snapshot.js'
import { recordOwnerId } from '../record-owner-id.js'
import { arkmeEmojiTokenSafePrefix } from '../arkme-emoji-text.js'
import { isDshAgentInputRawRecord } from '../dsh-agent-input-source.js'
import { projectCallRecord } from '../call-record-presentation.js'
import { arkmeRecordTextFormat, arkmeMarkdownHashTagRanges } from '../markdown.js'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import type {
  ArkmeRecordReeditAttachmentSelection,
  ArkmeRecordReeditAttachmentView,
  ArkmeRecordReeditCommitResult,
  ArkmeRecordReeditCommand,
  ArkmeRecordReeditDiscardPreparedContext,
  ArkmeRecordReeditDiscardResult,
  ArkmeRecordReeditEditorSnapshot,
  ArkmeRecordReeditPrepareInput,
  ArkmeRecordReeditPreparedContext,
} from '../record-reedit-contract.js'
import { ArkmeRecordReeditDraftConflict, parseArkmeRecordReeditCapture } from '../record-reedit-contract.js'
import { arkmeBackgroundSoundContent } from '../record-background-sound.js'
import { RecordReeditSubmissions, recordReeditSubmissionView, type RecordReeditExecutionOutcome } from './record-reedit-submissions.js'
import {
  recordReeditAttachmentChanges, recordReeditAttachmentSelection, recordReeditMediaGroups,
  recordReeditIsBackgroundSound, recordReeditWithAttachments, type ArkmeRecordReeditFiles,
} from './record-reedit-attachments.js'
import { arkmeNormalizedFileMimeType, arkmePickedFileKind } from '../file-transfer-contract.js'
import type {
  ArkmeCachedQueryResult,
  ArkmeCachedSnapshot,
  ArkmeContentBlock,
  ArkmeConversationWriteResult,
  ArkmeCreateFileAssetRecordResult,
  ArkmeCreateTextResult,
  ArkmeHumanMentionInput,
  ArkmeBotMentionInput,
  ArkmeLongArticleDetail,
  ArkmeLongArticleDraft,
  ArkmePendingWrite,
  ArkmeRecordTagList,
  ArkmeRecordCaptureContext,
  ArkmeRecordCursor,
  ArkmeRecordReeditDraft,
  ArkmeSelfRecordItem,
  ArkmeSelfRecordList,
  ArkmeSelfSummary,
  ArkmeTimelineItem,
  ArkmeUploadedAsset,
} from '../types.js'
import { arkmeHashTagContentPayload, arkmeHashTagPayload } from '../hashtag.js'
import { projectRecordRecordingForward } from '../recording-forward-presentation.js'
import { MediaService } from './media-service.js'
import { ArkmePrivacyVisibilityService, arkmePrivacyLockedRecord, arkmePrivacyLockedTopic } from './privacy-visibility.js'
import type { ArkmeSourceRefPayload } from './source-service.js'
import { ArkmePluginError, ArkmeUpstreamResponseError, ServiceRuntime, objectValue, stringValue } from './service.js'

export interface ArkmeRecordSourceReader {
  sourceScopeKey(source:ArkmeSourceRefPayload):Promise<string>
  authorizeGroupDelegation(source:ArkmeSourceRefPayload,session:ArkmeSessionCredentials,signal?:AbortSignal):Promise<void>
  topicHierarchyKey(userId: number, topicUid: string): Promise<string>
  openSourceRef(sourceRef: string, expectedUserId: number): Promise<ArkmeSourceRefPayload>
}

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function listValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

const MAX_DEFAULT_CATEGORY_FILTER_BACKFILL_PAGES = 5
const RECORD_REEDIT_SUPPORTED_TEMPLATE_KINDS = new Set([1, 2, 3, 4])

function integerLikeValue(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed)) return Math.trunc(parsed)
  }
  return 0
}

function recordCreationSource(raw: unknown): number {
  const item = objectValue(raw)
  const core = objectValue(item.record_core)
  return integerLikeValue(item.creation_source ?? item.creationSource ?? core.creation_source ?? core.creationSource)
}

function isDSHAgentInputRecord(raw: unknown): boolean {
  return isDshAgentInputRawRecord(raw)
}

function safeFailureMessage(error: unknown): string {
  if (error instanceof ArkmePluginError) return error.message
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return '未知错误'
}

function canonicalJSON(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>
    return `{${Object.keys(source).sort().map(key => `${JSON.stringify(key)}:${canonicalJSON(source[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function cloneKnownFields(source: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(source, field) && source[field] !== undefined) {
      result[field] = structuredClone(source[field])
    }
  }
  return result
}

const RECORD_REEDIT_DYNAMIC_PHOTO_FIELDS = [
  'logical_uid', 'role', 'source_platform', 'source_packaging',
  'presentation_timestamp_millis', 'duration_millis',
] as const

function recordReeditDynamicPhoto(raw: unknown): Record<string, unknown> | undefined {
  const source = objectValue(raw)
  if (Object.keys(source).length === 0) return undefined
  return cloneKnownFields(source, RECORD_REEDIT_DYNAMIC_PHOTO_FIELDS)
}

function recordReeditReadContentPayload(raw: unknown): Record<string, unknown> | undefined {
  const source = objectValue(raw)
  if (Object.keys(source).length === 0) return undefined
  // A card may use the text template, but is not a plain editable Record.
  // Apply the same shape boundary to Tool and browser entrypoints.
  if (['forward_records', 'shared_recording', 'structured_anchor', 'call_record']
    .some(key => Object.keys(objectValue(source[key])).length > 0)) {
    throw new ArkmePluginError('record-reedit-shape-unsupported', '卡片类内容暂不支持普通重新编辑，原内容和草稿均保留', false, 409)
  }
  if (listValue(source.legacy_file_refs).length > 0) {
    throw new ArkmePluginError(
      'record-reedit-legacy-files-unsupported',
      '该快记包含尚未升级的历史附件，当前无法安全重新编辑',
      false,
      409,
    )
  }
  const output = cloneKnownFields(source, ['payload_kind', 'schema_version', 'text_state', 'text_format'])
  if(source.excerpt !== undefined)output.excerpt=structuredClone(source.excerpt)
  // Background waveform belongs to the original Record, independently of editable attachments.
  if (listValue(source.background_sound_amplitudes).length > 0) {
    output.background_sound_amplitudes = structuredClone(source.background_sound_amplitudes)
  }
  const mediaRefs = listValue(source.media_refs).map(rawRef => {
    const ref = objectValue(rawRef)
    if (ref.legacy_file_ref === true) {
      throw new ArkmePluginError(
        'record-reedit-legacy-files-unsupported',
        '该快记包含尚未升级的历史附件，当前无法安全重新编辑',
        false,
        409,
      )
    }
    const writable = cloneKnownFields(ref, [
      'file_asset_uid', 'render_role', 'sort_order', 'duration_sec', 'file_name',
    ])
    if (recordReeditIsBackgroundSound(ref)) {
      writable.content_file_role = 4
    }
    const dynamicPhoto = recordReeditDynamicPhoto(ref.dynamic_photo)
    if (dynamicPhoto !== undefined) writable.dynamic_photo = dynamicPhoto
    return writable
  }).filter(ref => Object.keys(ref).length > 0)
  if (mediaRefs.length > 0) output.media_refs = mediaRefs

  const voiceSource = objectValue(source.voice)
  if (Object.keys(voiceSource).length > 0) {
    if (voiceSource.legacy_file_ref === true) {
      throw new ArkmePluginError(
        'record-reedit-legacy-files-unsupported',
        '该快记包含尚未升级的历史附件，当前无法安全重新编辑',
        false,
        409,
      )
    }
    output.voice = cloneKnownFields(voiceSource, [
      'source_file_asset_uid', 'duration_millis', 'transcription_state', 'file_name',
    ])
  }
  const mentionMetadata = objectValue(source.mention_metadata)
  if (Object.keys(mentionMetadata).length > 0) {
    const writable = cloneKnownFields(mentionMetadata, ['schema_version', 'source_checksum'])
    const humanMentions = listValue(mentionMetadata.human_mentions)
      .map(rawMention => cloneKnownFields(objectValue(rawMention), [
        'user_id', 'display_name_snapshot', 'start_index', 'length',
      ]))
      .filter(mention => Object.keys(mention).length > 0)
    const botMentions = listValue(mentionMetadata.bot_mentions)
      .map(rawMention => cloneKnownFields(objectValue(rawMention), [
        'bot_uid', 'display_name_snapshot', 'start_index', 'length',
      ]))
      .filter(mention => Object.keys(mention).length > 0)
    if (humanMentions.length > 0) writable.human_mentions = humanMentions
    if (botMentions.length > 0) writable.bot_mentions = botMentions
    output.mention_metadata = writable
  }
  const locationMentions = listValue(source.location_mentions)
    .map(rawMention => cloneKnownFields(objectValue(rawMention), [
      'poi_name', 'address', 'lat', 'lon', 'city', 'county', 'road', 'provider', 'place_id',
      'start_index', 'length',
    ]))
    .filter(mention => Object.keys(mention).length > 0)
  if (locationMentions.length > 0) output.location_mentions = locationMentions
  const hashTags = listValue(source.hash_tags).map(rawTag => cloneKnownFields(objectValue(rawTag), ['tag', 'start_index', 'length']))
  if (hashTags.length > 0) output.hash_tags = hashTags
  return output
}

function assertRecordReeditTextEditable(
  contentPayload: Record<string, unknown> | undefined, currentText: string, nextText: string, hasMentionInputs: boolean,
): void {
  if (nextText !== currentText
    && ((!hasMentionInputs && Object.keys(objectValue(contentPayload?.mention_metadata)).length > 0)
      || listValue(contentPayload?.location_mentions).length > 0)) {
    throw new ArkmePluginError(
      'record-reedit-rich-text-unsupported',
      '该快记包含 @ 或位置内容，当前只能保持正文不变后修改标题',
      false,
      409,
    )
  }
}

function recordReeditContentPayloadForWrite(
  contentPayload: Record<string, unknown> | undefined,
  currentText: string,
  nextText: string,
  mentions?: { metadata: Record<string, unknown> | undefined },
): Record<string, unknown> | undefined {
  if (contentPayload === undefined && mentions?.metadata === undefined) return arkmeHashTagContentPayload(nextText)
  assertRecordReeditTextEditable(contentPayload, currentText, nextText, mentions !== undefined)
  const output = structuredClone(contentPayload ?? { payload_kind: 1, schema_version: 1, text_state: 1 })
  if (mentions !== undefined) {
    if (mentions.metadata === undefined) delete output.mention_metadata
    else output.mention_metadata = mentions.metadata
  }
  if (nextText !== currentText) {
    const excerpt=readRecordExcerpt(contentPayload?.excerpt,currentText)
    const ownStart=excerpt?.kind==='forward'
      ? excerpt.quote_end+(nextText.slice(excerpt.quote_end).startsWith('\n\n附言\n')?'\n\n附言\n'.length:0)
      : excerpt?.note_start??0
    const hashTags = arkmeHashTagPayload(nextText.slice(ownStart)).map(tag=>({...tag,start_index:tag.start_index+ownStart}))
    if (hashTags.length > 0) output.hash_tags = hashTags
    else delete output.hash_tags
  }
  if (nextText !== currentText && Object.prototype.hasOwnProperty.call(output, 'text_state')) output.text_state = nextText === '' ? 3 : 1
  return output
}

function recordReeditHasAttachments(contentPayload: Record<string, unknown> | undefined): boolean {
  if (contentPayload === undefined) return false
  return listValue(contentPayload.media_refs).some(ref => !recordReeditIsBackgroundSound(objectValue(ref)))
    || Object.keys(objectValue(contentPayload.voice)).length > 0
}

interface RecordReeditOwnerSnapshot {
  attachmentData: Record<string, unknown>
  source: ArkmeSourceRefPayload
  sourceIdentityKey: string
  itemUid: string
  ownerUserId: number
  originContainerRef: string
  title: string
  textContent: string
  templateKind: number
  displayKind: number
  contentPayload?: Record<string, unknown>
  recordDurationMillis: number
  editDurationMillis: number
  sendAtMillis: number
  status: number
  version: number
  fingerprint: string
}

function recordReeditFingerprint(input: Omit<RecordReeditOwnerSnapshot, 'source' | 'sourceIdentityKey' | 'fingerprint' | 'attachmentData'>): string {
  return createHash('sha256').update(canonicalJSON(input)).digest('hex')
}

export function arkmeRecordCaptureContextPayload(input: ArkmeRecordCaptureContext): Record<string, unknown> {
  const clientName = input.clientName?.trim().slice(0, 120) ?? ''
  const networkName = input.networkName?.trim().slice(0, 120) ?? ''
  const electric = input.electric === undefined ? undefined : Math.trunc(input.electric)
  const charge = Math.trunc(input.charge ?? 0)
  return {
    ...(clientName === '' ? {} : { client_name: clientName }),
    ...(networkName === '' ? {} : { network_name: networkName }),
    ...(electric === undefined || electric < 0 || electric > 100 ? {} : { electric }),
    ...(charge < 1 || charge > 3 ? {} : { charge }),
  }
}

function normalizedRecordCaptureContext(input: ArkmeRecordCaptureContext | undefined): ArkmeRecordCaptureContext | undefined {
  if (input === undefined) return undefined
  const payload = arkmeRecordCaptureContextPayload(input)
  const clientName = stringValue(payload.client_name)
  const networkName = stringValue(payload.network_name)
  const electric = numberValue(payload.electric)
  const charge = numberValue(payload.charge)
  const normalized: ArkmeRecordCaptureContext = {
    ...(clientName === '' ? {} : { clientName }),
    ...(networkName === '' ? {} : { networkName }),
    ...(payload.electric === undefined ? {} : { electric }),
    ...(charge === 0 ? {} : { charge }),
  }
  return Object.keys(normalized).length === 0 ? undefined : normalized
}

export const STALE_PERSONAL_SEND_AT_MS = 5 * 60 * 1000

export type PersonalRecordWriteReceipt =
  | { readonly state: 'not_accepted' }
  | {
      readonly state: 'accepted'
      readonly acceptedAt: number
      readonly completionStatus: 'completed' | 'pending'
      readonly recordStatus: number
      readonly currentVersion: number
    }
  | { readonly state: 'unavailable' }

export function parsePositiveRecordInt(raw: unknown): number | undefined {
  const value = Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

export function isAuthoritativeActiveV1Record(status: number, version: number | undefined): boolean {
  return status === 1 && (version === undefined || version === 1)
}

export function isRecordCreateRejection(error: unknown): boolean {
  return error instanceof ArkmeUpstreamResponseError && error.code === 'arkme-code-40001' && !error.writeOutcomeUnknown
}

export function isRecordStaleVersionError(error: unknown): boolean {
  return isRecordCreateRejection(error)
    && /^record version is stale(?:（服务错误码 40001）)?$/.test((error as Error).message)
}

export function reconcileSelfFeedSuperseded(
  runtime: Pick<ServiceRuntime, 'config' | 'stateStore'> | undefined,
  userId: number,
  recordUid: string,
  status: number,
  version: number | undefined,
): void {
  const environment = runtime?.config?.environment
  if (!environment) return
  try {
    runtime.stateStore?.selfFeed?.reconcileSupersededReceipt?.(environment, userId, recordUid, status, version)
  } catch { /* Disk self-feed reconciliation cannot roll back authoritative owner settlement. */ }
}

export async function readPersonalRecordWriteReceipt(
  runtime: Pick<ServiceRuntime, 'authenticatedPost'>,
  session: ArkmeSessionCredentials,
  recordUid: string,
  signal?: AbortSignal,
): Promise<PersonalRecordWriteReceipt> {
  if (typeof runtime.authenticatedPost !== 'function') {
    return { state: 'unavailable' }
  }
  const requestOptions = { bypassCache: true, cacheMs: 0, lane: 'interactive-read' as const }
  const read = (route: string) => runtime.authenticatedPost<Record<string, unknown>>(
    route,
    { record_uid: recordUid },
    session,
    signal,
    requestOptions,
  )
  let data: Record<string, unknown>
  try {
    data = await read('/api/v1/records/receipt/get')
  } catch (error) {
    if (!isBackendRouteUnavailable(error)) throw error
    try {
      data = await read('/api/v1/records/write-receipt/get')
    } catch (fallbackError) {
      if (isBackendRouteUnavailable(fallbackError)) return { state: 'unavailable' }
      throw fallbackError
    }
  }
  if (data.record_uid !== recordUid || typeof data.accepted !== 'boolean') {
    throw new ArkmePluginError('record-send-receipt-unverified', '原快记回执无法核对，请稍后重试', true, 409)
  }
  if (data.accepted === false) return { state: 'not_accepted' }
  const acceptedAt = Number(data.accepted_at)
  const completionStatus = data.completion_status === 'completed' || data.completion_status === 'pending'
    ? data.completion_status
    : undefined
  if (!Number.isSafeInteger(acceptedAt) || acceptedAt <= 0 || completionStatus === undefined) {
    throw new ArkmePluginError('record-send-receipt-unverified', '原快记回执状态未就绪，请稍后重试', true, 409)
  }
  const rawStatus = Number(data.record_status)
  const rawVersion = Number(data.current_version)
  return {
    state: 'accepted',
    acceptedAt,
    completionStatus,
    recordStatus: Number.isSafeInteger(rawStatus) && rawStatus > 0 ? rawStatus : 1,
    currentVersion: Number.isSafeInteger(rawVersion) && rawVersion > 0 ? rawVersion : 1,
  }
}

export class RecordService {
  private readonly reeditEditors = new Map<string, { owner: RecordReeditOwnerSnapshot; view: ArkmeRecordReeditEditorSnapshot }>()
  private readonly submissions: RecordReeditSubmissions
  private readonly reeditAdmissions = new Map<string, Promise<unknown>>()
  private readonly activeToolCommits = new Set<string>()
  private readonly activeUiCommits = new Map<string, number>()
  private closed = false
  selfRoles?: SelfRoleService

  async createPersonalRecord<T>(
    path: string,
    body: Record<string, unknown>,
    session?: ArkmeSessionCredentials,
    signal?: AbortSignal,
    options: Parameters<ServiceRuntime['authenticatedPost']>[4] & { omitSelfRoleSnapshot?: boolean } = {},
  ): Promise<T> {
    const { omitSelfRoleSnapshot, ...postOptions } = options
    const account = session ?? await this.runtime.requireSession()
    const uid = String(body.record_uid ?? '')
    const snapshot = omitSelfRoleSnapshot === true ? undefined : await this.selfRoles?.prepare(account, uid)
    const payload = { ...body, ...(snapshot === undefined ? {} : { self_role_snapshot: snapshot }) }
    const isTopicCreate = path === '/api/v1/topics/records/create'
    const cache = path === '/api/v1/records/create' || isTopicCreate ? this.runtime.stateStore?.selfFeed : undefined
    const environment = this.runtime.config?.environment
    let ticket: number | undefined
    try { if (cache && environment) ticket = cache.reserve(environment, account.userId, uid) } catch { /* Sending remains available if the projection is unavailable. */ }
    try {
      const result = await this.runtime.authenticatedPost<T>(path, payload, account, signal, postOptions)
      const receipt = objectValue(result)
      const receiptStatus = numberValue(isTopicCreate ? (receipt.record_status ?? receipt.status) : receipt.status)
      const receiptVersion = parsePositiveRecordInt(isTopicCreate ? (receipt.record_version ?? receipt.version) : receipt.version)
      const receiptSendAt = parsePositiveRecordInt(receipt.send_at)
      if (cache && environment && ticket !== undefined && uid && receipt.record_uid === uid && isAuthoritativeActiveV1Record(receiptStatus, receiptVersion)) {
        try {
          const item = this.recordTimelineItemFromRaw({
            record_core: {
              ...payload,
              ...(receiptSendAt === undefined ? {} : { send_at: receiptSendAt }),
              status: receiptStatus,
              owner_user_id: account.userId,
            },
          }, account.userId, { isMe: true })
          cache.acknowledge(environment, account.userId, ticket, { ...item, localState: 'synced', awaitingTimelineProjection: true })
        } catch { /* A local projection failure cannot roll back the owner's accepted create. */ }
      }
      if (snapshot !== undefined) await this.selfRoles?.acknowledge(account, uid, snapshot)
      return result
    } finally {
      if (cache && environment && ticket !== undefined) {
        try { cache.release(environment, account.userId, ticket) } catch { /* Reservations expire independently of delivery. */ }
      }
    }
  }

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly media: MediaService,
    private readonly source: ArkmeRecordSourceReader,
    private readonly privacy = new ArkmePrivacyVisibilityService(runtime),
    private readonly reeditFiles?: ArkmeRecordReeditFiles,
    onReeditCommitted?: (userId: number, itemUid: string) => Promise<void>,
    private readonly resolveReeditMentions?: (
      source: ArkmeSourceRefPayload, text: string, humans: ArkmeHumanMentionInput[], bots: ArkmeBotMentionInput[],
      session: ArkmeSessionCredentials, textFormat: 'plain' | 'markdown',teams?:import('../types.js').ArkmeTeamMentionInput[],
    ) => Promise<ResolvedMentions>,
    private readonly currentSenderSnapshot?: (session: ArkmeSessionCredentials) => Promise<{ avatar?: string; nickname?: string } | undefined>,
    private readonly forwardProfiles?: Pick<ProfileService, 'sealProfileImageRef'> & Partial<Pick<ProfileService, 'cachedProfileForSend'>>,
  ) {
    this.submissions = new RecordReeditSubmissions({
      list: userId => this.runtime.stateStore.listRecordReeditSubmissions(userId),
      put: (userId, job, expectedId) => {
        this.assertReeditActive()
        const persist = async () => {
          this.assertReeditActive()
          await this.runtime.stateStore.putRecordReeditSubmission(userId, job, expectedId)
        }
        const refs = [...(job.draft.attachments?.flatMap(item => item.fileRef === undefined ? [] : [item.fileRef]) ?? []),
          ...(job.draft.capture?.backgroundSound?.fileRefs ?? [])]
        return expectedId !== job.submissionId && refs.length > 0
          ? this.recordReeditFiles().withReferences(refs, userId, persist) : persist()
      },
      committed: async (userId, itemUid) => {
        if ((await this.runtime.requireSession()).userId === userId && !this.closed) await onReeditCommitted?.(userId, itemUid)
      },
      commit: async (job, beforeWrite) => {
        let writeStarted = false
        try {
          const result = await this.executeRecordReeditCommand(job, async (fingerprint, _owner, write) => {
            await beforeWrite(fingerprint)
            writeStarted = true
            return await write()
          }, { exclusive: false })
          return { kind: 'committed', result }
        } catch (error) { return this.recordReeditExecutionFailure(error, writeStarted) }
      },
      reconcile: async job => {
        try {
          const session = await this.runtime.requireSession()
          if (session.userId !== job.context.expectedUserId || !job.expectedCommittedFingerprint) {
            return { kind: 'uncertain', message: '请切回原账号后核对提交结果' }
          }
          return { kind: 'committed', result: await this.reconcileRecordReeditUnknownOutcome(session, job.context, job.expectedCommittedFingerprint, job.revisionUid) }
        } catch (error) { return this.recordReeditExecutionFailure(error, true, true) }
      },
    })
  }

  private recordReeditExecutionFailure(error: unknown, writeStarted: boolean, reconciling = false): RecordReeditExecutionOutcome {
    const message = error instanceof Error ? error.message : '保存失败，请恢复编辑后重试'
    if (error instanceof ArkmePluginError && error.code === 'record-reedit-conflict') return { kind: 'conflict', message }
    // An upload's unknown outcome is not evidence that the Record update ran.
    if (reconciling || (writeStarted && (!(error instanceof ArkmePluginError)
      || error.writeOutcomeUnknown || error.code === 'record-reedit-outcome-unknown'))) {
      return { kind: 'uncertain', message }
    }
    return { kind: 'failed', message }
  }

  private reeditBaselineKey(userId: number, sourceRef: string, itemUid: string): string {
    return JSON.stringify([userId, sourceRef, itemUid])
  }

  dispose(): void {
    this.closed = true
    this.submissions.dispose()
    this.reeditEditors.clear()
  }

  private assertReeditActive(): void {
    if (this.closed) throw new ArkmePluginError('record-reedit-unavailable', '插件已停止，请在新实例中恢复编辑或核对结果', false, 409)
  }

  async saveRecordReeditDraft(input: ArkmeRecordReeditPrepareInput) {
    return (await this.prepareLocalRecordReedit(input, true)).context
  }

  async submitRecordReedit(input: ArkmeRecordReeditPrepareInput) {
    const session = await this.runtime.requireSession()
    // Source capabilities can differ while addressing the same owned Record.
    const key = JSON.stringify([session.userId, input.itemUid.trim()])
    const work = (this.reeditAdmissions.get(key) ?? Promise.resolve()).catch(() => undefined)
      .then(() => this.acceptRecordReedit(input))
    this.reeditAdmissions.set(key, work)
    try { return await work }
    finally { if (this.reeditAdmissions.get(key) === work) this.reeditAdmissions.delete(key) }
  }

  private async acceptRecordReedit(input: ArkmeRecordReeditPrepareInput) {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(input.sourceRef, session.userId)
    const identity = await this.recordReeditSourceIdentityKey(source)
    await this.submissions.settleKnownCompletions(session.userId, identity, input.itemUid)
    const previous = (await this.runtime.stateStore.listRecordReeditSubmissions(session.userId)).find(job => job.context.itemUid === input.itemUid && job.context.sourceIdentityKey === identity)
    if (previous && ['pending', 'committing', 'uncertain'].includes(previous.state)) {
      if ((input.newText === undefined || input.newText === previous.draft.textContent)
        && (input.newTitle === undefined || input.newTitle.trim() === previous.draft.title)
        && (input.mentions === undefined || JSON.stringify(input.mentions) === JSON.stringify(previous.draft.mentions))
        && (input.attachments === undefined || JSON.stringify(input.attachments) === JSON.stringify(previous.draft.attachments))) {
        return recordReeditSubmissionView(previous)
      }
      // Newer content supersedes the previous in-flight/uncertain submission without blocking the user.
    }
    const { context, owner, view } = await this.prepareLocalRecordReedit(input, false)
    const draft = await this.runtime.stateStore.getRecordReeditDraft(context.expectedUserId, context.sourceIdentityKey, context.itemUid)
    if (!draft || draft.draftRevision !== context.draftRevision) throw new ArkmeRecordReeditDraftConflict('草稿已变化，请重新读取')
    const selections = draft.attachments ?? view.attachments.map(item => item.selection)
    const attachments = await this.recordReeditAttachmentViews(owner, selections, view.attachments.flatMap(item => item.block ? [item.block] : []))
    if ((await this.runtime.requireSession()).userId !== context.expectedUserId) throw new ArkmePluginError('record-reedit-account-changed', '账号已切换，请重新打开', false, 409)
    const voiceFileAssetUid = stringValue(objectValue(owner.contentPayload?.voice).source_file_asset_uid)
    const editorSnapshot = await this.currentSenderSnapshot?.(session)
    return await this.submissions.accept({ context, draft, attachments, ...(editorSnapshot ? { editorSnapshot } : {}),
      ...(voiceFileAssetUid ? { voiceFileAssetUid } : {}), ...(view.voiceBlock ? { voiceBlock: view.voiceBlock } : {}) })
  }

  async recordReeditSubmissions(sourceRef: string) {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    return await this.submissions.list(session.userId, await this.recordReeditSourceIdentityKey(source))
  }

  async resumeRecordReeditSubmissions(sourceRef: string, reconcile = false): Promise<void> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    await this.submissions.resume(session.userId, await this.recordReeditSourceIdentityKey(source), reconcile, sourceRef)
  }

  async acknowledgeRecordReeditSubmission(sourceRef: string, submissionId: string, version: number): Promise<void> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (!Number.isSafeInteger(version) || version <= 0) return
    const identity = await this.recordReeditSourceIdentityKey(source)
    await this.submissions.settleKnownCompletions(session.userId, identity)
    this.assertReeditActive()
    await this.runtime.stateStore.acknowledgeRecordReeditSubmission(session.userId, identity, submissionId, version)
  }

  async prepareRecordReedit(
    input: ArkmeRecordReeditPrepareInput,
    options: { expectedBaseVersion?: number; draftOnly?: boolean } = {},
  ): Promise<ArkmeRecordReeditPreparedContext> {
    const session = await this.runtime.requireSession()
    const sourceRef = input.sourceRef.trim()
    const itemUid = input.itemUid.trim()
    if (sourceRef === '' || itemUid === '') {
      throw new ArkmePluginError('record-reedit-target-invalid', '重新编辑目标无效', false)
    }
    const owner = await this.recordReeditOwnerSnapshot(sourceRef, itemUid, session)
    await this.submissions.settleKnownCompletions(session.userId, owner.sourceIdentityKey, itemUid)
    const expectedVersion = input.expectedVersion ?? options.expectedBaseVersion
    return await this.prepareRecordReeditCandidate({ ...input, sourceRef, itemUid,
      ...(expectedVersion === undefined ? {} : { expectedVersion }),
    }, owner, session, options.draftOnly === true)
  }

  private async prepareLocalRecordReedit(input: ArkmeRecordReeditPrepareInput, draftOnly: boolean) {
    this.assertReeditActive()
    const session = await this.runtime.requireSession()
    const sourceRef = input.sourceRef.trim()
    const itemUid = input.itemUid.trim()
    let editor = this.reeditEditors.get(this.reeditBaselineKey(session.userId, sourceRef, itemUid))
    if (!editor) editor = await this.loadRecordReeditEditor(sourceRef, itemUid, session)
    await this.source.openSourceRef(sourceRef, session.userId)
    const context = await this.prepareRecordReeditCandidate({ ...input, sourceRef, itemUid }, editor.owner, session, draftOnly)
    return { context, ...editor }
  }

  private reeditMentionResolver(owner: RecordReeditOwnerSnapshot, text: string, session: ArkmeSessionCredentials): NewMentionResolver | undefined {
    const resolve = this.resolveReeditMentions
    return resolve === undefined ? undefined : (humans, bots,teams) => resolve(
      owner.source, text, humans, bots, session, arkmeRecordTextFormat(owner.contentPayload),teams,
    )
  }

  private async prepareRecordReeditCandidate(
    input: ArkmeRecordReeditPrepareInput, owner: RecordReeditOwnerSnapshot, session: ArkmeSessionCredentials, draftOnly: boolean,
  ): Promise<ArkmeRecordReeditPreparedContext> {
    const { sourceRef, itemUid } = input
    const capture = input.capture === undefined ? undefined : parseArkmeRecordReeditCapture(input.capture)
    const previous = await this.runtime.stateStore.getRecordReeditDraft(
      session.userId, owner.sourceIdentityKey, itemUid,
    )
    const expectedBaseVersion = input.expectedVersion
    if (expectedBaseVersion !== undefined
      && (!Number.isSafeInteger(expectedBaseVersion) || expectedBaseVersion <= 0)) {
      throw new ArkmePluginError('record-reedit-version-invalid', '重新编辑版本无效，请重新打开后再试', false, 409)
    }
    const hasNewText = input.newText !== undefined
    if (!hasNewText && input.newTitle === undefined && input.attachments === undefined && previous === undefined) {
      throw new ArkmePluginError('record-reedit-draft-not-found', '该快记没有可恢复的重新编辑草稿，请提供新的正文', false, 404)
    }
    if (input.expectedDraftRevision !== undefined
      && (!Number.isSafeInteger(input.expectedDraftRevision) || input.expectedDraftRevision < 0
        || input.expectedDraftRevision !== (previous?.draftRevision ?? 0))) {
      throw new ArkmePluginError('record-reedit-draft-changed', '重新编辑草稿已变化，请重新打开后确认', false, 409)
    }
    const attachments = input.attachments === undefined ? previous?.attachments
      : recordReeditAttachmentSelection(input.attachments, owner.contentPayload)
    if (owner.displayKind === 1 && (attachments?.length ?? 0) > 0) {
      throw new ArkmePluginError('record-reedit-shape-unsupported', '长文只支持纯文本，不能添加附件；请使用普通快记', false, 409)
    }
    const candidateText = input.newText ?? previous?.textContent ?? owner.textContent
    const textContent = arkmeRecordTextFormat(owner.contentPayload) === 'markdown' ? candidateText : candidateText.trim()
    const title = (input.newTitle ?? previous?.title ?? owner.title).trim()
    const maxTextLength = owner.displayKind === 1 ? 40_000 : this.runtime.config.maxTextLength
    const hasVoice = stringValue(objectValue(owner.contentPayload?.voice).source_file_asset_uid) !== ''
    const hasMedia = attachments === undefined ? recordReeditHasAttachments(owner.contentPayload) : attachments.length > 0
    if ((!draftOnly && textContent.trim() === '' && !hasVoice && !hasMedia) || textContent.length > maxTextLength || title.length > 100) {
      throw new ArkmePluginError('record-reedit-content-invalid', '重新编辑的标题或正文长度无效', false)
    }
    const leadingTrim = candidateText.length - candidateText.trimStart().length
    const mentions = input.mentions === undefined ? previous?.mentions : input.mentions.map(mention => ({
      ...mention, startIndex: mention.startIndex - (arkmeRecordTextFormat(owner.contentPayload) === 'markdown' ? 0 : leadingTrim),
    }))
    if (mentions !== undefined) {
      const prepared = prepareRecordReeditMentions(owner.contentPayload, owner.textContent, textContent, mentions,
        owner.source.kind === 'group_chat', arkmeRecordTextFormat(owner.contentPayload))
      // Drafts persist intent, not a current Chat authorization or a write payload.
      if (!draftOnly) await recordReeditMentionMetadata(textContent, prepared, this.reeditMentionResolver(owner, textContent, session))
    }
    assertRecordReeditTextEditable(owner.contentPayload, owner.textContent, textContent, mentions !== undefined)
    if (input.attachments !== undefined && !draftOnly) {
      for (const item of attachments ?? []) {
        if (item.fileRef !== undefined) await this.recordReeditFiles().readLocal(item.fileRef)
      }
    }
    if (capture?.backgroundSound && !draftOnly) for (const ref of capture.backgroundSound.fileRefs) {
      const { file } = await this.recordReeditFiles().readLocal(ref)
      if (!file.mimeType.startsWith('audio/')) throw new ArkmePluginError('background-sound-file-invalid', '背景音必须是音频文件', false, 400)
    }
    if ((await this.runtime.requireSession()).userId !== session.userId) {
      throw new ArkmePluginError('record-reedit-account-changed', '当前账号已变化，请切回原账号后重新确认', false, 409)
    }
    const preservesExpectedBaseline = expectedBaseVersion !== undefined
      && previous?.baseVersion === expectedBaseVersion
    const retainsAttachmentBaseline = input.attachments === undefined && previous?.attachments !== undefined
    const baseVersion = retainsAttachmentBaseline ? previous.baseVersion : expectedBaseVersion ?? owner.version
    const baseContentFingerprint = preservesExpectedBaseline
      || retainsAttachmentBaseline
      ? previous.baseContentFingerprint
      : owner.fingerprint
    const editing = await this.putRecordReeditDraft(session.userId, {
      schemaVersion: 1,
      sourceIdentityKey: owner.sourceIdentityKey,
      lastSourceRef: sourceRef,
      itemUid,
      title,
      textContent,
      ...(mentions === undefined ? {} : { mentions }),
      ...(attachments === undefined ? {} : { attachments }),
      baseVersion,
      baseContentFingerprint,
      editDurationMillis: previous?.editDurationMillis ?? owner.editDurationMillis,
      ...(capture ?? previous?.capture ? { capture: capture ?? previous!.capture! } : {}),
      updatedAtMillis: Date.now(),
    }, input.expectedDraftRevision ?? previous?.draftRevision ?? 0)
    return {
      expectedUserId: session.userId,
      sourceRef,
      sourceIdentityKey: owner.sourceIdentityKey,
      sourceKind: owner.source.kind,
      sourceDisplayName: owner.source.displayName,
      itemUid,
      draftRevision: editing.draftRevision,
      baseVersion: editing.baseVersion,
      baseContentFingerprint: editing.baseContentFingerprint,
      oldTitle: owner.title,
      oldTextPreview: arkmeEmojiTokenSafePrefix(owner.textContent, 160, 'codeUnits'),
      newTitle: title,
      newTextPreview: arkmeEmojiTokenSafePrefix(textContent, 160, 'codeUnits'),
      sendAtMillis: owner.sendAtMillis,
      preservesAttachments: attachments === undefined && recordReeditHasAttachments(owner.contentPayload),
      ...(attachments === undefined ? {} : { attachmentChanges: recordReeditAttachmentChanges(owner.contentPayload, attachments) }),
    }
  }

  async worldPublishSource(sourceRef: string, itemUid: string, signal?: AbortSignal): Promise<import('../world-publish-source.js').WorldPublishSourceDraft> {
    const session = await this.runtime.requireSession()
    signal?.throwIfAborted()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (!['send_to_self', 'default_category', 'topic', 'private_chat', 'group_chat'].includes(source.kind)) throw new ArkmePluginError('world-source-invalid', '仅支持将自己发出的内容发到世界', false, 403)
    const owner = await this.recordReeditOwnerSnapshot(sourceRef, itemUid, session, source, signal)
    const blocks = await this.recordReeditMediaBlocks(owner, session)
    const attachments = await this.recordReeditAttachmentViews(owner, recordReeditMediaGroups(owner.contentPayload).map(group => ({ fileAssetUid: group.fileAssetUid })), blocks)
    const voiceUid = stringValue(objectValue(owner.contentPayload?.voice).source_file_asset_uid)
    if (voiceUid && !attachments.some(item => item.asset?.fileAssetUid === voiceUid)) {
      const block = blocks.find(item => item.fileAssetUid === voiceUid)
      attachments.push({ selection: { fileAssetUid: voiceUid }, asset: { fileAssetUid: voiceUid, fileName: block?.fileName ?? '语音', mimeType: block?.mimeType ?? 'audio/mpeg', fileKind: 2, size: block?.size ?? 0 }, ...(block ? { block } : {}), ...(block ? {} : { unavailable: true }) })
    }
    signal?.throwIfAborted()
    const current = await this.runtime.requireSession()
    if (current.userId !== session.userId || current.refreshToken !== session.refreshToken) throw new ArkmePluginError('world-source-account-changed', '账号已变化，请重新打开发布窗口', false, 409)
    return { sourceRef, itemUid: owner.itemUid, sourceLabel: source.displayName, version: owner.version, title: owner.title, textContent: owner.textContent,
      textFormat: arkmeRecordTextFormat(owner.contentPayload), sendAtMillis: owner.sendAtMillis, attachments }
  }

  async recordReeditEditor(sourceRefInput: string, itemUidInput: string): Promise<ArkmeRecordReeditEditorSnapshot> {
    const session = await this.runtime.requireSession()
    return (await this.loadRecordReeditEditor(sourceRefInput.trim(), itemUidInput.trim(), session)).view
  }

  private async loadRecordReeditEditor(sourceRef: string, itemUid: string, session: ArkmeSessionCredentials) {
    this.assertReeditActive()
    if (sourceRef === '' || itemUid === '') {
      throw new ArkmePluginError('record-reedit-target-invalid', '重新编辑目标无效', false)
    }
    const owner = await this.recordReeditOwnerSnapshot(sourceRef, itemUid, session)
    const baselineKey = this.reeditBaselineKey(session.userId, sourceRef, itemUid)
    await this.submissions.settleKnownCompletions(session.userId, owner.sourceIdentityKey, itemUid)
    let draft = await this.runtime.stateStore.getRecordReeditDraft(
      session.userId, owner.sourceIdentityKey, itemUid,
    )
    if (!draft) {
      const failed = (await this.runtime.stateStore.listRecordReeditSubmissions(session.userId)).find(job => job.context.itemUid === itemUid && job.context.sourceIdentityKey === owner.sourceIdentityKey && job.state === 'failed')
      if (failed) draft = await this.putRecordReeditDraft(session.userId, { ...failed.draft, lastSourceRef: sourceRef }, 0)
    }
    const selections = recordReeditMediaGroups(owner.contentPayload).map(group => ({ fileAssetUid: group.fileAssetUid }))
    const blocks = await this.recordReeditMediaBlocks(owner, session)
    const voiceFileAssetUid = stringValue(objectValue(owner.contentPayload?.voice).source_file_asset_uid)
    const voiceBlock = blocks.find(block => block.kind === 'audio' && block.fileAssetUid === voiceFileAssetUid)
    const attachments = await this.recordReeditAttachmentViews(owner, selections, blocks)
    const draftAttachments = draft?.attachments === undefined ? undefined
      : await this.recordReeditAttachmentViews(owner, draft.attachments, blocks)
    if ((await this.runtime.requireSession()).userId !== session.userId) {
      throw new ArkmePluginError('record-reedit-account-changed', '当前账号已变化，请重新打开', false, 409)
    }
    const snapshot: ArkmeRecordReeditEditorSnapshot = {
      sourceRef,
      itemUid,
      title: owner.title,
      textContent: owner.textContent,
      mentions: recordReeditMentionProjection(owner.contentPayload, owner.textContent, arkmeRecordTextFormat(owner.contentPayload)),
      textFormat: arkmeRecordTextFormat(owner.contentPayload),
      sendAtMillis: owner.sendAtMillis,
      templateKind: owner.templateKind,
      displayKind: owner.displayKind,
      version: owner.version,
      maxTextLength: owner.displayKind === 1 ? 40_000 : this.runtime.config.maxTextLength,
      preservesAttachments: recordReeditHasAttachments(owner.contentPayload),
      attachments,
      hasVoice: voiceFileAssetUid !== '',
      ...(voiceBlock ? { voiceBlock } : {}),
      maxAttachments: owner.displayKind === 1 ? 0 : 9,
      ...(draft === undefined ? {} : { draft: {
        title: draft.title,
        textContent: draft.textContent,
        mentions: draft.mentions ?? (draft.textContent === owner.textContent ? recordReeditMentionProjection(owner.contentPayload, owner.textContent, arkmeRecordTextFormat(owner.contentPayload)) : []),
        updatedAtMillis: draft.updatedAtMillis,
        baseVersion: draft.baseVersion,
        draftRevision: draft.draftRevision,
        ...(draftAttachments === undefined ? {} : { attachments: draftAttachments }),
      } }),
    }
    // Bounded editor contexts, never treated as authoritative at remote commit.
    this.assertReeditActive()
    const editor = { owner, view: snapshot }
    this.reeditEditors.delete(baselineKey)
    if (this.reeditEditors.size >= 100) {
      this.reeditEditors.delete(this.reeditEditors.keys().next().value!)
    }
    this.reeditEditors.set(baselineKey, editor)
    return editor
  }

  async commitRecordReedit(context: ArkmeRecordReeditPreparedContext): Promise<ArkmeRecordReeditCommitResult> {
    const session = await this.runtime.requireSession()
    if (session.userId !== context.expectedUserId) throw new ArkmePluginError('record-reedit-account-changed', '账号已切换，请重新确认', false, 409)
    await this.submissions.settleKnownCompletions(session.userId, context.sourceIdentityKey, context.itemUid)
    const active = (await this.runtime.stateStore.listRecordReeditSubmissions(session.userId)).some(job => job.context.itemUid === context.itemUid
      && job.context.sourceIdentityKey === context.sourceIdentityKey && ['pending', 'committing', 'uncertain'].includes(job.state))
    if (active) throw new ArkmePluginError('record-reedit-in-progress', '该快记已有提交正在保存或核对，请稍后重新确认', false, 409)
    const draft = await this.runtime.stateStore.getRecordReeditDraft(session.userId, context.sourceIdentityKey, context.itemUid)
    if (!draft || draft.draftRevision !== context.draftRevision) throw new ArkmePluginError('record-reedit-draft-changed', '重新编辑草稿已变化，请重新确认', false, 409)
    const editorSnapshot = await this.currentSenderSnapshot?.(session)
    const command = structuredClone({ context, draft, revisionUid: randomUUID(), ...(editorSnapshot ? { editorSnapshot } : {}) })
    return await this.executeRecordReeditCommand(command, async (fingerprint, owner, write) => {
      const selections = draft.attachments ?? recordReeditMediaGroups(owner.contentPayload).map(group => ({ fileAssetUid: group.fileAssetUid }))
      const blocks = await this.recordReeditMediaBlocks(owner, session)
      const attachments = await this.recordReeditAttachmentViews(owner, selections, blocks)
      const voiceFileAssetUid = stringValue(objectValue(owner.contentPayload?.voice).source_file_asset_uid)
      const voiceBlock = blocks.find(block => block.kind === 'audio' && block.fileAssetUid === voiceFileAssetUid)
      const latest = await this.runtime.stateStore.getRecordReeditDraft(session.userId, context.sourceIdentityKey, context.itemUid)
      if (latest?.draftRevision !== draft.draftRevision) throw new ArkmePluginError('record-reedit-draft-changed', '重新编辑草稿已变化，请重新确认', false, 409)
      let failure: unknown
      const outcome = await this.submissions.writeConfirmed({ ...command, attachments,
        ...(voiceFileAssetUid ? { voiceFileAssetUid } : {}), ...(voiceBlock ? { voiceBlock } : {}) }, fingerprint, async () => {
        try {
          const current = await this.runtime.stateStore.getRecordReeditDraft(session.userId, context.sourceIdentityKey, context.itemUid)
          if (current?.draftRevision !== draft.draftRevision) throw new ArkmePluginError('record-reedit-draft-changed', '重新编辑草稿已变化，请重新确认', false, 409)
          return { kind: 'committed', result: await write() }
        }
        catch (error) { failure = error; return this.recordReeditExecutionFailure(error, true) }
      })
      if (outcome.kind === 'committed') return outcome.result
      throw failure
    })
  }

  private async executeRecordReeditCommand(command: ArkmeRecordReeditCommand,
    atWrite: (fingerprint: string, owner: RecordReeditOwnerSnapshot, write: () => Promise<ArkmeRecordReeditCommitResult>) => Promise<ArkmeRecordReeditCommitResult>,
    options: { exclusive?: boolean } = {}): Promise<ArkmeRecordReeditCommitResult> {
    const { context } = command
    const key = JSON.stringify([context.expectedUserId, context.sourceIdentityKey, context.itemUid])
    const isExclusive = options.exclusive !== false
    if (isExclusive) {
      if (this.activeToolCommits.has(key) || (this.activeUiCommits.get(key) ?? 0) > 0) {
        throw new ArkmePluginError('record-reedit-in-progress', '该快记正在提交，请稍后重新确认', false, 409)
      }
      this.activeToolCommits.add(key)
      try { return await this.performRecordReeditCommit(command, atWrite) }
      finally { this.activeToolCommits.delete(key) }
    }
    if (this.activeToolCommits.has(key)) {
      throw new ArkmePluginError('record-reedit-in-progress', '该快记正在提交，请稍后重新确认', false, 409)
    }
    this.activeUiCommits.set(key, (this.activeUiCommits.get(key) ?? 0) + 1)
    try { return await this.performRecordReeditCommit(command, atWrite) }
    finally {
      const remaining = (this.activeUiCommits.get(key) ?? 1) - 1
      if (remaining <= 0) this.activeUiCommits.delete(key)
      else this.activeUiCommits.set(key, remaining)
    }
  }

  private async performRecordReeditCommit(command: ArkmeRecordReeditCommand,
    atWrite: (fingerprint: string, owner: RecordReeditOwnerSnapshot, write: () => Promise<ArkmeRecordReeditCommitResult>) => Promise<ArkmeRecordReeditCommitResult>): Promise<ArkmeRecordReeditCommitResult> {
    const { context, draft } = command
    const session = await this.runtime.requireSession()
    if (session.userId !== context.expectedUserId) {
      throw new ArkmePluginError('record-reedit-account-changed', '当前账号已变化，请切回原账号后重新确认', false, 409)
    }
    const source = await this.source.openSourceRef(context.sourceRef, session.userId)
    const sourceIdentityKey = await this.recordReeditSourceIdentityKey(source)
    if (sourceIdentityKey !== context.sourceIdentityKey) {
      throw new ArkmePluginError('record-reedit-source-changed', '重新编辑来源已变化，请重新发起', false, 409)
    }
    if (draft === undefined || draft.draftRevision !== context.draftRevision) {
      throw new ArkmePluginError('record-reedit-draft-changed', '重新编辑草稿已变化，请重新确认', false, 409)
    }
    const owner = await this.recordReeditOwnerSnapshot(context.sourceRef, context.itemUid, session, source)
    if (draft.textContent.trim() === ''
      && stringValue(objectValue(owner.contentPayload?.voice).source_file_asset_uid) === ''
      && (draft.attachments === undefined ? !recordReeditHasAttachments(owner.contentPayload) : draft.attachments.length === 0)) {
      throw new ArkmePluginError('record-reedit-content-invalid', '请保留正文或至少一个附件', false)
    }
    const mentionUpdate = draft.mentions === undefined ? undefined : { metadata: await recordReeditMentionMetadata(
      draft.textContent, prepareRecordReeditMentions(owner.contentPayload, owner.textContent, draft.textContent, draft.mentions,
        owner.source.kind === 'group_chat', arkmeRecordTextFormat(owner.contentPayload)),
      this.reeditMentionResolver(owner, draft.textContent, session),
    ) }
    const body = this.recordReeditUpdateBody(owner, draft.title, draft.textContent, mentionUpdate)
    if (command.revisionUid) body.revision_uid = command.revisionUid
    body.edit_at = draft.capture?.completedAtMillis ?? draft.updatedAtMillis
    if (command.editorSnapshot) body.editor_snapshot = command.editorSnapshot
    delete body.edit_duration_millis
    body.edit_duration_known = draft.capture?.durationMillis !== undefined
    if (draft.attachments !== undefined) {
      const selection = recordReeditAttachmentSelection(draft.attachments, owner.contentPayload)
      const fileRefs = selection.flatMap(item => item.fileRef === undefined ? [] : [item.fileRef])
      const assets = fileRefs.length === 0 ? [] : await this.recordReeditFiles().uploadRefs(fileRefs)
      if ((await this.runtime.requireSession()).userId !== session.userId) {
        throw new ArkmePluginError('record-reedit-account-changed', '当前账号已变化，请切回原账号后重新确认', false, 409)
      }
      const updated = recordReeditWithAttachments(recordReeditReadContentPayload(body.content_payload), selection,
        new Map(fileRefs.map((ref, index) => [ref, assets[index]!])))
      body.template_kind = updated.templateKind
      body.content_payload = updated.contentPayload
      if (draft.textContent === '' && updated.contentPayload.text_state === 1) updated.contentPayload.text_state = 3
    }
    if (draft.capture) {
      const capture = parseArkmeRecordReeditCapture(draft.capture)
      const point = capture.location
      body.edit_capture_context = { schema_version: 1, captured_at: capture.completedAtMillis,
        device_state: capture.captureContext.clientName ? 'recorded' : 'unavailable',
        location_state: point ? 'recorded' : 'not_recorded',
        ...arkmeRecordCaptureContextPayload(capture.captureContext),
        ...(point ? { automatic_location: { lat: point.latitude, lon: point.longitude, captured_at: point.capturedAtMillis,
          ...(point.accuracyMeters === undefined ? {} : { accuracy_meters: point.accuracyMeters }),
          ...(point.altitudeMeters === undefined ? {} : { alt: point.altitudeMeters }),
          ...(point.speedMetersPerSecond === undefined ? {} : { speed: point.speedMetersPerSecond }) } } : {}) }
      if (capture.durationMillis !== undefined) {
        const total = owner.editDurationMillis + capture.durationMillis
        if (!Number.isSafeInteger(total)) throw new ArkmePluginError('record-reedit-duration-invalid', '编辑时长超出范围', false, 400)
        body.edit_duration_millis = total
      }
      const payload: Record<string, unknown> = { payload_kind: 1, schema_version: 1, text_state: draft.textContent ? 1 : 3, ...objectValue(body.content_payload) }
      const refs = listValue(payload.media_refs).map(objectValue).filter(ref => numberValue(ref.content_file_role) !== 4)
      const assets = capture.backgroundSound ? await this.recordReeditFiles().uploadRefs(capture.backgroundSound.fileRefs) : []
      const sound = arkmeBackgroundSoundContent(assets.length ? { assets, amplitudes: capture.backgroundSound!.amplitudes } : undefined, refs.length)
      const hasVoice = stringValue(objectValue(payload.voice).source_file_asset_uid) !== ''
      const kind = hasVoice ? (refs.length + sound.refs.length > 0 ? 4 : 3) : payload.payload_kind
      if (hasVoice) body.template_kind = kind
      body.content_payload = { ...payload, payload_kind: kind, media_refs: [...refs, ...sound.refs], background_sound_amplitudes: sound.amplitudes }
    }
    const committedContentPayload = recordReeditReadContentPayload(body.content_payload)
    const { source: _source, sourceIdentityKey: _sourceIdentityKey, fingerprint: _fingerprint, attachmentData: _attachmentData, ...baseFields } = owner
    const expectedCommittedFingerprint = recordReeditFingerprint({
      ...baseFields,
      title: draft.title,
      textContent: draft.textContent,
      templateKind: numberValue(body.template_kind),
      ...(committedContentPayload === undefined ? {} : { contentPayload: committedContentPayload }),
      version: owner.version + 1,
      editDurationMillis: body.edit_duration_millis === undefined ? owner.editDurationMillis : numberValue(body.edit_duration_millis),
    })
    if ((await this.runtime.requireSession()).userId !== session.userId) {
      throw new ArkmePluginError('record-reedit-account-changed', '当前账号已变化，请切回原账号后重新确认', false, 409)
    }
    return await atWrite(expectedCommittedFingerprint, owner, async () => {
      if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('record-reedit-account-changed', '账号已切换，请恢复编辑后重新确认', false, 409)
      this.assertReeditActive()
      if(source.groupDelegation)await this.source.authorizeGroupDelegation(source,session)
      try {
        const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
          '/api/v1/records/update', body, session, undefined, { trackWriteOutcome: true },
        )
        return this.recordReeditCommitResult(context, data, command.revisionUid, body)
      } catch (error) {
        if (!(error instanceof ArkmePluginError) || error.writeOutcomeUnknown !== true) throw error
        return await this.reconcileRecordReeditUnknownOutcome(
          session, context, expectedCommittedFingerprint, command.revisionUid,
        )
      }
    })
  }

  async prepareDiscardRecordReeditDraft(
    sourceRefInput: string,
    itemUidInput: string,
  ): Promise<ArkmeRecordReeditDiscardPreparedContext> {
    const session = await this.runtime.requireSession()
    const sourceRef = sourceRefInput.trim()
    const itemUid = itemUidInput.trim()
    if (sourceRef === '' || itemUid === '') {
      throw new ArkmePluginError('record-reedit-target-invalid', '重新编辑目标无效', false)
    }
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    const sourceIdentityKey = await this.recordReeditSourceIdentityKey(source)
    const draft = await this.runtime.stateStore.getRecordReeditDraft(session.userId, sourceIdentityKey, itemUid)
    if (draft === undefined) {
      throw new ArkmePluginError('record-reedit-draft-not-found', '该快记没有可放弃的重新编辑草稿', false, 404)
    }
    return {
      expectedUserId: session.userId,
      sourceRef,
      sourceIdentityKey,
      sourceDisplayName: source.displayName,
      itemUid,
      draftRevision: draft.draftRevision,
      textPreview: arkmeEmojiTokenSafePrefix(draft.textContent, 160, 'codeUnits'),
    }
  }

  async discardRecordReeditDraft(
    context: ArkmeRecordReeditDiscardPreparedContext,
  ): Promise<ArkmeRecordReeditDiscardResult> {
    const session = await this.runtime.requireSession()
    if (session.userId !== context.expectedUserId) {
      throw new ArkmePluginError('record-reedit-account-changed', '当前账号已变化，请切回原账号后重新确认', false, 409)
    }
    const source = await this.source.openSourceRef(context.sourceRef, session.userId)
    const sourceIdentityKey = await this.recordReeditSourceIdentityKey(source)
    if (sourceIdentityKey !== context.sourceIdentityKey) {
      throw new ArkmePluginError('record-reedit-source-changed', '重新编辑来源已变化，请重新发起', false, 409)
    }
    this.assertReeditActive()
    if (!await this.runtime.stateStore.discardRecordReeditCandidate(
      session.userId, sourceIdentityKey, context.itemUid, context.draftRevision,
    )) {
      throw new ArkmePluginError('record-reedit-draft-changed', '重新编辑草稿已变化，请重新确认', false, 409)
    }
    return { status: 'discarded', itemUid: context.itemUid }
  }

  async excerptNavigationSource(recordUid:string,signal?:AbortSignal):Promise<import('../record-excerpt.js').RecordExcerptSource> {
    const session=await this.runtime.requireSession()
    const raw=await this.runtime.authenticatedPost<Record<string,unknown>>('/api/v1/records/detail',{record_uid:recordUid},session,signal,{bypassCache:true,cacheMs:0,lane:'interactive-read'})
    const core=objectValue(raw.record_core),excerpt=readRecordExcerpt(objectValue(core.content_payload).excerpt,stringValue(core.text_content))
    if(core.record_uid!==recordUid||Number(core.owner_user_id)!==session.userId||Number(core.status)!==1||Number(core.content_access_state??raw.content_access_state)!==1||arkmePrivacyLockedRecord(raw)||!excerpt?.source)throw new ArkmePluginError('excerpt-source-unavailable','这条摘录没有可访问的原文位置',false,404)
    return excerpt.source
  }

  /** Personal detail access never depends on a Home entry or a Team/Chat grant. */
  async personalRecordDetail(recordUid: string, signal?: AbortSignal): Promise<ArkmeTimelineItem> {
    const session = await this.runtime.requireSession()
    const uid = recordUid.trim()
    if (!uid) throw new ArkmePluginError('record-uid-required', '快记标识无效', false, 400)
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/detail', { record_uid: uid }, session, signal, { lane: 'interactive-read', bypassCache: true },
    )
    const core = objectValue(data.record_core)
    if (stringValue(core.record_uid) !== uid || recordOwnerId(core.owner_user_id) !== session.userId
      || numberValue(core.status) !== 1 || numberValue(core.content_access_state ?? data.content_access_state) !== 1
      || arkmePrivacyLockedRecord(data)) {
      throw new ArkmePluginError('record-detail-unavailable', '此快记暂不可查看', false, 403)
    }
    const media = await this.media.hydrateRecordMediaPage([data], session, signal)
    signal?.throwIfAborted()
    const current = await this.runtime.accountScopedSession()
    if (!current || current.userId !== session.userId || current.refreshToken !== session.refreshToken) {
      throw new ArkmePluginError('record-account-changed', '登录账号已变化，请重新打开', false, 409)
    }
    const item = this.recordTimelineItemFromRaw(data, session.userId, {
      displayItems: media.displayItemsByRecordUid.get(uid) ?? [],
      mediaUnavailable: media.unavailableRecordUids.has(uid),
    })
    await this.hydrateForwardAvatars(data, session.userId, item)
    return item
  }

  async longArticleDetail(sourceRef: string, itemUid: string, signal?: AbortSignal): Promise<ArkmeLongArticleDetail> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if(source.groupDelegation)await this.source.authorizeGroupDelegation(source,session,signal)
    const uid = itemUid.trim()
    if (uid === '') throw new ArkmePluginError('long-article-item-invalid', '长文记录标识无效', false)
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/detail', { record_uid: uid }, session, signal,
    )
    if(source.groupDelegation)await this.source.authorizeGroupDelegation(source,session,signal)
    const core = objectValue(data.record_core)
    const recordUid = stringValue(core.record_uid).trim()
    const templateKind = numberValue(core.template_kind)
    const displayKind = numberValue(core.display_kind)
    if (recordUid !== uid || (templateKind !== 8 && displayKind !== 1)) {
      throw new ArkmePluginError('long-article-not-found', '未找到可用的长文详情', false, 404)
    }
    const originContainerRef = stringValue(core.origin_container_ref).trim()
    if (source.kind === 'topic') {
      const topicUid = stringValue(objectValue(data.topic_core).topic_uid).trim()
      if (topicUid !== source.ownerRef) throw new ArkmePluginError('long-article-source-mismatch', '长文不属于当前会话', false, 403)
    } else if (source.kind === 'private_chat' || source.kind === 'group_chat') {
      if (originContainerRef !== source.ownerRef) throw new ArkmePluginError('long-article-source-mismatch', '长文不属于当前会话', false, 403)
    } else if (numberValue(core.owner_user_id) !== session.userId) {
      throw new ArkmePluginError('long-article-source-mismatch', '长文不属于当前会话', false, 403)
    }
    const contentBlocks = listValue(objectValue(core.content_payload).media_refs).length === 0 ? [] : await (async () => {
      const hydration = await this.media.hydrateRecordMediaPage([data], session)
      return this.media.richContentBlocks(data, session.userId, hydration.displayItemsByRecordUid.get(recordUid) ?? [])
    })()
    const recordDurationMillis = Math.max(0, Math.trunc(numberValue(core.record_duration_millis)))
    const editDurationMillis = Math.max(0, Math.trunc(numberValue(core.edit_duration_millis)))
    const topic = objectValue(data.topic_core), topicUid = stringValue(topic.topic_uid).trim()
    const personalTopic = numberValue(core.owner_user_id) === session.userId
      && source.kind !== 'private_chat' && source.kind !== 'group_chat'
      && topicUid && !arkmePrivacyLockedTopic(data)
    const metadata = personalTopic ? await readTopicMetadata(this.runtime, session, topicUid, signal) : undefined
    const selfTopic = metadata?.topicKind === 1 && metadata.privacyState === 1
      ? { topicHierarchyKey: await this.source.topicHierarchyKey(session.userId, topicUid), title: stringValue(topic.title) } : undefined
    return {
      actionItem: { ...this.recordTimelineItemFromRaw(data, session.userId, { selfTopic }), contentBlocks,
        recordOwnerUserId: numberValue(core.owner_user_id) },
      ...(numberValue(core.create_at ?? core.created_at) > 0 ? { createdAtMillis: numberValue(core.create_at ?? core.created_at) } : {}),
      sourceRef,
      itemUid: recordUid,
      title: stringValue(core.title),
      textContent: stringValue(core.text_content),
      textFormat: arkmeRecordTextFormat(core),
      contentBlocks,
      sendAtMillis: Math.trunc(numberValue(core.send_at)),
      updateAtMillis: Math.trunc(numberValue(core.update_at)),
      recordDurationMillis,
      editDurationMillis,
      thinkingDurationMillis: recordDurationMillis + editDurationMillis,
      version: Math.trunc(numberValue(core.version)),
      editable: numberValue(core.owner_user_id) === session.userId && numberValue(core.creator_user_id) === session.userId,
    }
  }

  async updateLongArticle(
    sourceRef: string,
    itemUid: string,
    input: import('../types.js').ArkmeLongArticleUpdateInput & { assets?: import('../types.js').ArkmeUploadedAsset[] },
  ): Promise<ArkmeLongArticleDetail> {
    const editAt = input.editAtMillis ?? Date.now(), revisionUid = input.revisionUid ?? randomUUID()
    if (!Number.isSafeInteger(editAt) || editAt <= 0 || !/^[a-zA-Z0-9._:-]{1,128}$/.test(revisionUid)) throw new ArkmePluginError('long-article-update-invalid', '编辑时间或标识无效', false)
    if (this.runtime.config.richMediaSendEnabled === false) {
      throw new ArkmePluginError('rich-content-disabled', '长文编辑已被插件配置关闭', false, 403)
    }
    const session = await this.runtime.requireSession()
    const detail = await this.longArticleDetail(sourceRef, itemUid)
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    const sourceIdentityKey = await this.recordReeditSourceIdentityKey(source)
    this.assertLongArticleDraftHasNoAttachmentChanges(
      await this.runtime.stateStore.getRecordReeditDraft(session.userId, sourceIdentityKey, itemUid),
    )
    const title = input.title.trim()
    const textFormat = input.textFormat ?? detail.textFormat ?? 'plain'
    const textContent = textFormat === 'markdown' ? input.textContent : input.textContent.trim()
    const assets = input.assets ?? []
    const editDurationMillis = Math.max(0, Math.trunc(input.editDurationMillis))
    if (!detail.editable) throw new ArkmePluginError('long-article-not-editable', '只能编辑自己发布的长文', false, 403)
    if (title === '' || title.length > 100 || textContent === '' || textContent.length > 40000) {
      throw new ArkmePluginError('long-article-update-invalid', '长文内容无效', false, 409)
    }
    if(source.groupDelegation)await this.source.authorizeGroupDelegation(source,session)
    try {
    await this.runtime.authenticatedPost<Record<string, unknown>>('/api/v1/records/update', {
      record_uid: detail.itemUid,
      template_kind: assets.length ? 2 : 1,
      content_payload: { schema_version: 1, payload_kind: assets.length ? 2 : 1, text_state: textContent ? 1 : 3, text_format: textFormat,
        media_refs: assets.map((asset, index) => ({ file_asset_uid: asset.fileAssetUid, content_file_role: 1, render_role: 1, sort_order: index, file_name: asset.fileName, ...(asset.durationSec && Number.isFinite(asset.durationSec) && asset.durationSec > 0 ? { duration_sec: Math.round(asset.durationSec) } : {}) })) },
      display_kind: 1,
      title,
      text_content: textContent,
      edit_duration_millis: editDurationMillis,
      edit_at: editAt,
      revision_uid: revisionUid,
    }, session, undefined, { trackWriteOutcome: true })
    } catch (error) {
      if (error instanceof ArkmePluginError && error.writeOutcomeUnknown) {
        try {
          await this.recordReeditAcceptedReceipt(session, itemUid, revisionUid)
          return await this.longArticleDetail(sourceRef, itemUid)
        } catch { /* A failed reconciliation must retain the original uncertain outcome. */ }
      }
      throw error
    }
    return await this.longArticleDetail(sourceRef, itemUid)
  }

  async getLongArticleDraft(sourceRef: string, itemUid?: string, draftScope?:string): Promise<ArkmeLongArticleDraft | undefined> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    const uid = itemUid?.trim() || undefined
    const richDraft = await this.runtime.stateStore.getLongArticleDraft(session.userId, sourceRef, uid, draftScope)
    if (uid === undefined || richDraft?.autoPublish === true || richDraft?.textFormat === 'markdown' || richDraft?.images !== undefined) return richDraft
    const sourceIdentityKey = await this.recordReeditSourceIdentityKey(source)
    const current = await this.runtime.stateStore.getRecordReeditDraft(session.userId, sourceIdentityKey, uid)
    this.assertLongArticleDraftHasNoAttachmentChanges(current)
    if (current !== undefined) return this.longArticleDraftFromRecordReedit(current, sourceRef)
    const legacy = await this.runtime.stateStore.getLongArticleDraft(session.userId, sourceRef, uid, draftScope)
    if (legacy === undefined) return undefined
    const detail = await this.longArticleDetail(sourceRef, uid)
    const migrated = await this.putRecordReeditDraft(session.userId, {
      schemaVersion: 1,
      sourceIdentityKey,
      lastSourceRef: sourceRef,
      itemUid: uid,
      title: legacy.title,
      textContent: legacy.textContent,
      baseVersion: detail.version,
      baseContentFingerprint: this.longArticleContentFingerprint(detail),
      editDurationMillis: legacy.durationMillis,
      updatedAtMillis: legacy.updatedAtMillis,
    }, 0)
    this.assertReeditActive()
    await this.runtime.stateStore.removeLongArticleDraft(session.userId, sourceRef, uid)
    return this.longArticleDraftFromRecordReedit(migrated, sourceRef)
  }

  async putLongArticleDraft(draft: ArkmeLongArticleDraft): Promise<void> {
    if (draft.editAtMillis !== undefined && (!Number.isSafeInteger(draft.editAtMillis) || draft.editAtMillis <= 0)
      || draft.revisionUid !== undefined && !/^[a-zA-Z0-9._:-]{1,128}$/.test(draft.revisionUid)) throw new ArkmePluginError('long-article-draft-invalid', '编辑时间或标识无效', false)
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(draft.sourceRef, session.userId)
    if(draft.draftScope!==undefined&&(draft.draftScope.length>256||draft.draftScope.includes('\u0000')))throw new ArkmePluginError('article-draft-scope-invalid','草稿身份无效',false,400)
    const itemUid = draft.itemUid?.trim() || undefined
    if (draft.title.length > 100 || draft.textContent.length > 40000 || draft.durationMillis < 0) {
      throw new ArkmePluginError('long-article-draft-invalid', '长文草稿内容无效', false)
    }
    if (itemUid === undefined || draft.autoPublish === true || draft.textFormat === 'markdown' || draft.images !== undefined) {
      if (itemUid !== undefined && (!Number.isSafeInteger(draft.baseVersion) || (draft.baseVersion ?? 0) <= 0)) throw new ArkmePluginError('long-article-draft-base-version-required', '缺少草稿原版本，无法安全恢复，请保留内容后重新加载', false, 409)
      const persist = async () => await this.runtime.stateStore.putLongArticleDraft(session.userId, {
        ...draft,
        sourceRef: draft.sourceRef,
        title: draft.title,
        textContent: draft.textContent,
        durationMillis: Math.max(0, Math.trunc(draft.durationMillis)),
        updatedAtMillis: Date.now(),
      })
      const refs = draft.images?.flatMap(image => image.fileRef ? [image.fileRef] : []) ?? []
      if (refs.length) await this.recordReeditFiles().withReferences(refs, session.userId, persist)
      else await persist()
      return
    }
    const sourceIdentityKey = await this.recordReeditSourceIdentityKey(source)
    const current = await this.runtime.stateStore.getRecordReeditDraft(session.userId, sourceIdentityKey, itemUid)
    this.assertLongArticleDraftHasNoAttachmentChanges(current)
    const detail = current === undefined ? await this.longArticleDetail(draft.sourceRef, itemUid) : undefined
    await this.putRecordReeditDraft(session.userId, {
      schemaVersion: 1,
      sourceIdentityKey,
      lastSourceRef: draft.sourceRef,
      itemUid,
      title: draft.title,
      textContent: draft.textContent,
      baseVersion: current?.baseVersion ?? detail!.version,
      baseContentFingerprint: current?.baseContentFingerprint ?? this.longArticleContentFingerprint(detail!),
      editDurationMillis: Math.max(0, Math.trunc(draft.durationMillis)),
      updatedAtMillis: Date.now(),
    }, current?.draftRevision ?? 0)
    this.assertReeditActive()
    await this.runtime.stateStore.removeLongArticleDraft(session.userId, draft.sourceRef, itemUid)
  }

  async removeLongArticleDraft(sourceRef: string, itemUid?: string, expectedRecordUid?: string, draftScope?:string): Promise<void> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    const uid = itemUid?.trim() || undefined
    if (expectedRecordUid !== undefined) {
      if (uid !== undefined || expectedRecordUid.trim() === '') throw new ArkmePluginError('long-article-draft-invalid', '长文草稿标识无效', false)
      await this.runtime.stateStore.removeLongArticleDraft(session.userId, sourceRef, undefined, expectedRecordUid,draftScope)
      return
    }
    if (uid !== undefined) {
      const sourceIdentityKey = await this.recordReeditSourceIdentityKey(source)
      const current = await this.runtime.stateStore.getRecordReeditDraft(session.userId, sourceIdentityKey, uid)
      this.assertLongArticleDraftHasNoAttachmentChanges(current)
      if (current !== undefined) {
        this.assertReeditActive()
        await this.runtime.stateStore.removeRecordReeditDraft(
          session.userId, sourceIdentityKey, uid, current.draftRevision,
        )
      }
    }
    this.assertReeditActive()
    await this.runtime.stateStore.removeLongArticleDraft(session.userId, sourceRef, uid)
  }

  private async recordReeditSourceIdentityKey(source: ArkmeSourceRefPayload): Promise<string> {
    if(source.groupDelegation)return `arkme-record-reedit-source-v1.${createHmac('sha256',await this.runtime.stateStore.uniqueCode()).update(JSON.stringify(['delegated-reedit',this.runtime.config.environment,source.userId,await this.source.sourceScopeKey(source)])).digest('base64url')}`
    const digest = createHmac('sha256', await this.runtime.stateStore.uniqueCode())
      .update(`record-reedit-source-v1:${String(source.userId)}:${source.kind}:${source.ownerRef}`)
      .digest('base64url')
    return `arkme-record-reedit-source-v1.${digest}`
  }

  private async putRecordReeditDraft(userId: number, draft: Omit<ArkmeRecordReeditDraft, 'draftRevision'>, expectedRevision: number): Promise<ArkmeRecordReeditDraft> {
    try {
      this.assertReeditActive()
      const persist = async () => {
        this.assertReeditActive()
        return await this.runtime.stateStore.putRecordReeditDraft(userId, draft, expectedRevision)
      }
      const refs = [...(draft.attachments?.flatMap(item => item.fileRef === undefined ? [] : [item.fileRef]) ?? []),
        ...(draft.capture?.backgroundSound?.fileRefs ?? [])]
      return refs.length === 0 ? await persist() : await this.recordReeditFiles().withReferences(refs, userId, persist)
    } catch (error) {
      if (error instanceof ArkmeRecordReeditDraftConflict) {
        throw new ArkmePluginError('record-reedit-draft-changed', '重新编辑草稿已变化，请重新确认', false, 409)
      }
      throw error
    }
  }

  private assertLongArticleDraftHasNoAttachmentChanges(draft: ArkmeRecordReeditDraft | undefined): void {
    if (draft?.attachments !== undefined) {
      throw new ArkmePluginError('record-reedit-attachments-editor-required', '此草稿包含附件编辑，请使用重新编辑入口或 Arkme 重新编辑工具继续，不能在纯文本长文编辑器中覆盖', false, 409)
    }
  }

  private async recordReeditOwnerSnapshot(
    sourceRef: string,
    itemUid: string,
    session: ArkmeSessionCredentials,
    openedSource?: ArkmeSourceRefPayload,
    signal?: AbortSignal,
  ): Promise<RecordReeditOwnerSnapshot> {
    const source = openedSource ?? await this.source.openSourceRef(sourceRef, session.userId)
    if(source.groupDelegation)await this.source.authorizeGroupDelegation(source,session,signal)
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/detail', { record_uid: itemUid }, session, signal,
    )
    if(source.groupDelegation)await this.source.authorizeGroupDelegation(source,session,signal)
    const core = objectValue(data.record_core)
    if (stringValue(core.record_uid).trim() !== itemUid) {
      throw new ArkmePluginError('record-reedit-not-found', '未找到可重新编辑的快记', false, 404)
    }
    if (numberValue(core.owner_user_id) !== session.userId || numberValue(core.creator_user_id) !== session.userId) {
      throw new ArkmePluginError('record-reedit-not-editable', '只能重新编辑自己创建并拥有的快记', false, 403)
    }
    if (numberValue(core.status) !== 1 || arkmePrivacyLockedRecord(data)) {
      throw new ArkmePluginError('record-reedit-not-editable', '该快记当前不可重新编辑', false, 403)
    }
    const originContainerRef = stringValue(core.origin_container_ref).trim()
    const originKind = Math.trunc(numberValue(core.origin_kind))
    const sourceKind = Math.trunc(numberValue(core.source_kind))
    const personalSource = sourceKind === 1 || (sourceKind === 0 && originKind === 1)
    const topicSource = sourceKind === 2 || (sourceKind === 0 && originKind === 2)
    const topicUid = stringValue(objectValue(data.topic_core).topic_uid).trim()
    if (source.kind === 'topic') {
      if (!topicSource || topicUid !== source.ownerRef) {
        throw new ArkmePluginError('record-reedit-source-mismatch', '快记不属于当前来源', false, 403)
      }
    } else if (source.kind === 'private_chat' || source.kind === 'group_chat') {
      const expectedOriginKind = source.kind === 'private_chat' ? 3 : 4
      if (originKind !== expectedOriginKind || originContainerRef !== source.ownerRef) {
        throw new ArkmePluginError('record-reedit-source-mismatch', '快记不属于当前会话', false, 403)
      }
    } else if (source.kind === 'default_category') {
      if (!personalSource || topicUid !== '') {
        throw new ArkmePluginError('record-reedit-source-mismatch', '快记不属于未分类来源', false, 403)
      }
    } else if (source.kind === 'send_to_self' && !personalSource && !topicSource) {
      throw new ArkmePluginError('record-reedit-source-mismatch', '快记不属于发给自己的内容来源', false, 403)
    }
    const templateKind = Math.trunc(numberValue(core.template_kind))
    const displayKind = Math.trunc(numberValue(core.display_kind))
    if (!RECORD_REEDIT_SUPPORTED_TEMPLATE_KINDS.has(templateKind)) {
      throw new ArkmePluginError('record-reedit-shape-unsupported', '该内容形态暂不支持重新编辑', false, 409)
    }
    const version = Math.trunc(numberValue(core.version))
    if (version <= 0) throw new ArkmePluginError('record-reedit-detail-invalid', '快记版本无效，请刷新后重试', true, 502)
    if (objectValue(objectValue(core.content_payload).forward_records).source_type === 'long_recording_segments') {
      throw new ArkmePluginError('record-reedit-shape-unsupported', '录音片段快照不支持重新编辑', false, 409)
    }
    const contentPayload = recordReeditReadContentPayload(core.content_payload)
    const snapshotFields: Omit<RecordReeditOwnerSnapshot, 'source' | 'sourceIdentityKey' | 'fingerprint' | 'attachmentData'> = {
      itemUid,
      ownerUserId: session.userId,
      originContainerRef,
      templateKind,
      displayKind,
      title: stringValue(core.title),
      textContent: stringValue(core.text_content),
      ...(contentPayload === undefined ? {} : { contentPayload }),
      recordDurationMillis: Math.max(0, Math.trunc(numberValue(core.record_duration_millis))),
      editDurationMillis: Math.max(0, Math.trunc(numberValue(core.edit_duration_millis))),
      sendAtMillis: Math.trunc(numberValue(core.send_at)),
      status: 1,
      version,
    }
    return {
      attachmentData: data,
      source,
      sourceIdentityKey: await this.recordReeditSourceIdentityKey(source),
      ...snapshotFields,
      fingerprint: recordReeditFingerprint(snapshotFields),
    }
  }

  private recordReeditFiles(): ArkmeRecordReeditFiles {
    if (this.reeditFiles === undefined) throw new ArkmePluginError('file-flow-unavailable', '当前宿主不支持本地文件流程，请升级插件', false, 501)
    return this.reeditFiles
  }

  private async recordReeditMediaBlocks(owner: RecordReeditOwnerSnapshot, session: ArkmeSessionCredentials): Promise<ArkmeContentBlock[]> {
    if (!recordReeditHasAttachments(owner.contentPayload)) return []
    const hydration = await this.media.hydrateRecordMediaPage([owner.attachmentData], session)
    return this.media.richContentBlocks(owner.attachmentData, session.userId, hydration.displayItemsByRecordUid.get(owner.itemUid) ?? [])
  }

  private async recordReeditAttachmentViews(
    owner: RecordReeditOwnerSnapshot,
    selections: readonly ArkmeRecordReeditAttachmentSelection[],
    blocks: readonly ArkmeContentBlock[],
  ): Promise<ArkmeRecordReeditAttachmentView[]> {
    if (selections.length === 0) return []
    const localFiles = selections.some(item => item.fileRef !== undefined) ? await this.recordReeditFiles().files() : []
    const rawRefs = listValue(objectValue(objectValue(owner.attachmentData.record_core).content_payload).media_refs).map(objectValue)
    return selections.map(selection => {
      if (selection.fileRef !== undefined) {
        const file = localFiles.find(value => value.fileRef === selection.fileRef)
        return { selection, localFile: file ?? {
          fileRef: selection.fileRef, fileName: '附件已不可用，请移除或重新添加', mimeType: 'application/octet-stream', size: 0, fileKind: 4,
        }, ...(file === undefined ? { unavailable: true } : {}) }
      }
      const raw = rawRefs.find(item => item.file_asset_uid === selection.fileAssetUid)
      const block = blocks.find(item => item.fileAssetUid === selection.fileAssetUid)
      const fileName = block?.fileName ?? (stringValue(raw?.file_name) || '附件')
      const mimeType = block?.mimeType ?? arkmeNormalizedFileMimeType(stringValue(raw?.mime_type), fileName)
      return { selection, asset: {
        fileAssetUid: selection.fileAssetUid, fileName, mimeType,
        size: block?.size ?? numberValue(raw?.size), fileKind: arkmePickedFileKind(mimeType, fileName),
      }, ...(block === undefined ? {} : { block }), ...(raw === undefined ? { unavailable: true } : {}) }
    })
  }

  private recordReeditUpdateBody(
    owner: RecordReeditOwnerSnapshot,
    title: string,
    textContent: string,
    mentions?: { metadata: Record<string, unknown> | undefined },
  ): Record<string, unknown> {
    const contentPayload = recordReeditContentPayloadForWrite(owner.contentPayload, owner.textContent, textContent, mentions)
    return {
      record_uid: owner.itemUid,
      template_kind: owner.templateKind,
      ...(owner.displayKind <= 0 ? {} : { display_kind: owner.displayKind }),
      title,
      text_content: textContent,
      ...(contentPayload === undefined ? {} : { content_payload: contentPayload }),
      edit_duration_millis: owner.editDurationMillis,
    }
  }

  private recordReeditCommitResult(
    context: ArkmeRecordReeditPreparedContext,
    data: Record<string, unknown>,
    expectedRevisionUid?: string,
    submittedBody?: Record<string, unknown>,
  ): ArkmeRecordReeditCommitResult {
    const core = objectValue(data.record_core)
    const itemUid = stringValue(core.record_uid).trim()
    const version = Number(core.version)
    const revisionUid = stringValue(data.revision_uid).trim()
    if (itemUid !== context.itemUid || (!Number.isSafeInteger(version) || version <= 0) || revisionUid === '' || expectedRevisionUid !== undefined && revisionUid !== expectedRevisionUid) {
      throw new ArkmePluginError(
        'record-reedit-response-invalid', '快记更新响应不完整，正在等待状态确认', false, 502,
        { writeOutcomeUnknown: true },
      )
    }
    const media = (payload: unknown) => {
      const value = objectValue(payload)
      return JSON.stringify([stringValue(objectValue(value.voice).source_file_asset_uid),
        listValue(value.media_refs).map(objectValue).map(ref => [ref.file_asset_uid, ref.render_role ?? 1])])
    }
    const appliedToCurrent = submittedBody && typeof core.text_content === 'string'
      ? core.text_content === submittedBody.text_content && stringValue(core.title) === submittedBody.title
        && (core.template_kind === undefined || core.template_kind === submittedBody.template_kind)
        && (core.content_payload === undefined || media(core.content_payload) === media(submittedBody.content_payload))
      : undefined
    return { status: 'committed', itemUid, version, revisionUid, projectionState: 'pending',
      ...(appliedToCurrent === undefined ? {} : { appliedToCurrent }) }
  }

  private async recordReeditAcceptedReceipt(session: ArkmeSessionCredentials, itemUid: string, revisionUid: string): Promise<ArkmeRecordReeditCommitResult> {
    let data: Record<string, unknown>
    try {
      const read = (route: string) => this.runtime.authenticatedPost<Record<string, unknown>>(route, {
        record_uid: itemUid, revision_uid: revisionUid,
      }, session)
      try { data = await read('/api/v1/records/receipt/get') }
      catch (error) {
        if (!isBackendRouteUnavailable(error)) throw error
        data = await read('/api/v1/records/write-receipt/get')
      }
    } catch (cause) {
      throw new ArkmePluginError('record-reedit-outcome-unknown', '编辑回执暂时不可用，请稍后核对', false, 409, { cause })
    }
    if ((await this.runtime.requireSession()).userId !== session.userId) throw new ArkmePluginError('record-reedit-account-changed', '账号已切换，请切回原账号核对', false, 409)
    if (data.record_uid !== itemUid || data.revision_uid !== revisionUid || typeof data.accepted !== 'boolean') throw new ArkmePluginError('record-reedit-outcome-unknown', '编辑回执身份不匹配，请稍后核对', false, 409)
    const currentVersion = Number(data.current_version)
    const version = Number(data.accepted_version)
    if (data.accepted !== true || !Number.isSafeInteger(currentVersion) || !Number.isSafeInteger(version) || version <= 0 || version > currentVersion) throw new ArkmePluginError('record-reedit-outcome-unknown', '提交结果待确认，草稿已保留，请勿重复提交', false, 409)
    return { status: 'committed', itemUid, version, revisionUid, projectionState: 'pending', appliedToCurrent: false }
  }

  private async reconcileRecordReeditUnknownOutcome(
    session: ArkmeSessionCredentials,
    context: ArkmeRecordReeditPreparedContext,
    expectedCommittedFingerprint: string,
    revisionUid?: string,
  ): Promise<ArkmeRecordReeditCommitResult> {
    if (revisionUid) return await this.recordReeditAcceptedReceipt(session, context.itemUid, revisionUid)
    // Legacy persisted jobs lack revision identity; keep their conservative fingerprint recovery.
    let current: RecordReeditOwnerSnapshot
    try {
      current = await this.recordReeditOwnerSnapshot(context.sourceRef, context.itemUid, session)
    } catch (error) {
      throw new ArkmePluginError('record-reedit-outcome-unknown', '提交结果暂时无法确认，草稿已保留，请稍后查询，勿重复提交', false, 409, { cause: error })
    }
    if (current.version === context.baseVersion + 1 && current.fingerprint === expectedCommittedFingerprint) {
      return {
        status: 'committed', itemUid: current.itemUid, version: current.version,
        revisionUid: '', projectionState: 'pending',
      }
    }
    if (current.version === context.baseVersion && current.fingerprint === context.baseContentFingerprint) {
      throw new ArkmePluginError('record-reedit-outcome-unknown', '提交结果暂时无法确认，草稿已保留，请稍后查询，勿重复提交', false, 409)
    }
    throw new ArkmePluginError('record-reedit-conflict', '快记内容已变化，草稿已保留，请检查后重新确认', false, 409)
  }

  private longArticleContentFingerprint(detail: ArkmeLongArticleDetail): string {
    return createHash('sha256')
      .update(JSON.stringify([detail.itemUid, detail.title, detail.textContent, detail.version]))
      .digest('hex')
  }

  private longArticleDraftFromRecordReedit(
    draft: ArkmeRecordReeditDraft,
    sourceRef: string,
  ): ArkmeLongArticleDraft {
    return {
      sourceRef,
      itemUid: draft.itemUid,
      baseVersion: draft.baseVersion,
      title: draft.title,
      textContent: draft.textContent,
      durationMillis: draft.editDurationMillis,
      updatedAtMillis: draft.updatedAtMillis,
    }
  }

  async cachedSnapshot(): Promise<ArkmeCachedSnapshot> {
    const session = await this.runtime.requireSession()
    return await this.runtime.stateStore.cachedSnapshot(session.userId)
  }

  async queryCached(options: {
    query?: string
    limit: number
    beforeMillis?: number
  }): Promise<ArkmeCachedQueryResult> {
    const session = await this.runtime.requireSession()
    return await this.runtime.stateStore.queryCached(session.userId, options)
  }

  async refreshLatest(): Promise<void> {
    await Promise.all([this.summary(), this.list(50)])
  }

  async listTags(options: number | { limit?: number; query?: string; cursor?: string } = 100, signal?: AbortSignal): Promise<ArkmeRecordTagList> {
    const { limit = 100, query, cursor } = typeof options === 'number' ? { limit: options } : options
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/tags/list',
      {
        limit: Number.isFinite(limit) ? Math.max(1, Math.min(200, Math.trunc(limit))) : 100,
        ...(query === undefined ? {} : { query }),
        ...(cursor === undefined ? {} : { cursor }),
      },
      session,
      signal,
    )
    return {
      ...(typeof data.has_more === 'boolean' ? { hasMore: data.has_more } : {}),
      ...(typeof data.next_cursor === 'string' ? { nextCursor: data.next_cursor } : {}),
      items: listValue(data.items).flatMap(raw => {
        const item = objectValue(raw)
        const tagText = stringValue(item.tag_text ?? item.tagText).trim()
        if (tagText === '') return []
        return [{
          normalizedTag: stringValue(item.normalized_tag ?? item.normalizedTag).trim() || tagText.toLowerCase(),
          tagText,
          recordCount: Math.max(0, Math.trunc(numberValue(item.record_count ?? item.recordCount))),
          latestRecordUid: stringValue(item.latest_record_uid ?? item.latestRecordUid).trim(),
          latestSendAtMillis: Math.max(0, Math.trunc(numberValue(item.latest_send_at ?? item.latestSendAtMillis))),
        }]
      }),
    }
  }

  /**
   * Mirrors Flutter's post-commit tag sync. Record creation is already the
   * commit boundary, so a projection-side failure is diagnostic only and must
   * never turn an accepted message into a retryable send.
   */
  async syncCreatedRecordTags(
    recordUid: string,
    textContent: string,
    expectedUserId?: number,
    signal?: AbortSignal,
    textFormat?: 'plain' | 'markdown',
    offset = 0,
  ): Promise<void> {
    const tags = textFormat === 'markdown' ? arkmeMarkdownHashTagRanges(textContent).map(tag => ({ tag: tag.tag, start_index: tag.startIndex, length: tag.length })) : arkmeHashTagPayload(textContent)
    if (tags.length === 0) return
    try {
      const session = await this.runtime.requireSession()
      if (expectedUserId !== undefined && session.userId !== expectedUserId) return
      await this.runtime.authenticatedPost(
        '/api/v1/records/tags/set',
        {
          record_uid: recordUid.trim(),
          expected_record_version: 1,
          tags: tags.map(tag => ({
            tag_text: tag.tag,
            start_index: tag.start_index + offset,
            length: tag.length,
          })),
        },
        session,
        signal,
      )
    } catch (error) {
      if (signal?.aborted !== true) {
        console.warn('dsh-arkme: record tag post-commit sync failed', safeFailureMessage(error))
      }
    }
  }

  async refreshSnapshot(): Promise<ArkmeCachedSnapshot> {
    await this.refreshLatest()
    return await this.cachedSnapshot()
  }

  async summary(): Promise<ArkmeSelfSummary> {
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/uncategorized/summary',
      {},
      session,
    )
    const summary = {
      recordCount: numberValue(data.record_count),
      wordsCount: numberValue(data.words_count ?? data.available_text_rune_count),
      totalSec: numberValue(data.total_sec ?? data.available_voice_duration_sec),
    }
    await this.runtime.stateStore.cacheSummary(session.userId, summary)
    return summary
  }

  async list(limit: number, cursor?: ArkmeRecordCursor): Promise<ArkmeSelfRecordList> {
    const session = await this.runtime.requireSession()
    const snapshot = this.privacy.lockedRecordUidsSnapshot
      ? await this.privacy.lockedRecordUidsSnapshot(session)
      : { lockedRecordUids: await this.privacy.lockedRecordUids(session), epoch: undefined }
    const lockedRecordUids = snapshot.lockedRecordUids
    const snapshotEpoch = snapshot.epoch
    const normalizedLimit = Math.min(50, Math.max(1, Math.trunc(limit || 30)))
    let requestCursor = cursor
    let hasMore = false
    let backendNextCursor: ArkmeRecordCursor | undefined
    const visibleRawItems: unknown[] = []
    for (let pageIndex = 0; pageIndex < MAX_DEFAULT_CATEGORY_FILTER_BACKFILL_PAGES; pageIndex += 1) {
      const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
        '/api/v1/records/uncategorized/query',
        {
          limit: normalizedLimit,
          ...(requestCursor === undefined ? {} : {
            cursor_send_at: requestCursor.sendAtMillis,
            cursor_record_uid: requestCursor.recordUid,
          }),
        },
        session,
      )
      const rawPageItems = listValue(data.items)
      const discoveredProtectedUids: string[] = []
      const visiblePageItems = rawPageItems.filter(raw => {
        const uid = this.recordUid(raw)
        const rawProtected = arkmePrivacyLockedRecord(raw)
        if (rawProtected && uid !== '' && !lockedRecordUids.has(uid)) discoveredProtectedUids.push(uid)
        return !isDSHAgentInputRecord(raw) && !rawProtected && !lockedRecordUids.has(uid)
      })
      if (discoveredProtectedUids.length > 0) {
        this.privacy.observeProtectedRecords?.(session.userId, discoveredProtectedUids)
      }
      visibleRawItems.push(...visiblePageItems)
      hasMore = data.has_more === true
      const nextSendAt = numberValue(data.next_cursor_send_at)
      const nextUid = stringValue(data.next_cursor_record_uid)
      backendNextCursor = nextSendAt > 0 && nextUid !== ''
        ? { sendAtMillis: nextSendAt, recordUid: nextUid }
        : undefined
      const filteredCount = rawPageItems.length - visiblePageItems.length
      if (visibleRawItems.length >= normalizedLimit || !hasMore || backendNextCursor === undefined || filteredCount === 0) break
      requestCursor = backendNextCursor
    }
    const visibleOverflow = visibleRawItems.length > normalizedLimit
    const rawItems = visibleRawItems.slice(0, normalizedLimit)
    const media = await this.media.hydrateRecordMediaPage(rawItems, session)
    const items: ArkmeSelfRecordItem[] = []
    for (const raw of rawItems) {
      const recordUid = this.recordUid(raw)
      const displayItems = media.displayItemsByRecordUid.get(recordUid)
      const item = this.recordItem(raw, session.userId, {
        ...(displayItems === undefined ? {} : { displayItems }),
        mediaUnavailable: media.unavailableRecordUids.has(recordUid),
      })
      if (item === undefined) continue
      await this.hydrateForwardAvatars(raw, session.userId, item)
      items.push(item)
    }
    const lastVisibleRaw = rawItems.at(-1)
    const lastVisibleCursor = lastVisibleRaw === undefined ? undefined : {
      sendAtMillis: numberValue(objectValue(lastVisibleRaw).send_at ?? objectValue(objectValue(lastVisibleRaw).record_core).send_at),
      recordUid: this.recordUid(lastVisibleRaw),
    }
    const filledRequestedPage = rawItems.length >= normalizedLimit
    const nextCursor = lastVisibleCursor !== undefined
      && lastVisibleCursor.sendAtMillis > 0
      && lastVisibleCursor.recordUid !== ''
      && (visibleOverflow || (filledRequestedPage && hasMore))
      ? lastVisibleCursor
      : backendNextCursor
    const page: ArkmeSelfRecordList = {
      items,
      hasMore: hasMore || visibleOverflow,
      ...(nextCursor === undefined ? {} : { nextCursor }),
      ...(snapshotEpoch === undefined ? {} : { selfPrivacyEpoch: snapshotEpoch }),
    }
    await this.runtime.stateStore.cachePage(session.userId, page, cursor)
    return page
  }

  async createText(
    recordUid: string,
    textContent: string,
    options: { expectedUserId?: number; recordDurationMillis?: number; captureContext?: ArkmeRecordCaptureContext; excerpt?:RecordExcerpt; sendAtMillis?:number; signal?:AbortSignal; textFormat?: 'plain' | 'markdown' } = {},
  ): Promise<ArkmeCreateTextResult> {
    if (options.textFormat !== undefined && options.textFormat !== 'plain' && options.textFormat !== 'markdown') {
      throw new ArkmePluginError('text-format-invalid', '正文格式无效', false, 400)
    }
    if (options.textFormat === 'markdown' && this.runtime.config.markdownQuickNotesEnabled !== true) {
      throw new ArkmePluginError('markdown-send-disabled', 'Markdown 发送尚未开放，请稍后重试', false, 403)
    }
    if (options.textFormat === 'markdown' && options.excerpt !== undefined) {
      throw new ArkmePluginError('self-note-invalid', '摘录暂不支持 Markdown 格式', false, 400)
    }
    const session = await this.runtime.requireSession()
    if (options.expectedUserId !== undefined && options.expectedUserId !== session.userId) {
      throw new ArkmePluginError('file-account-changed', '账号已切换，本次发送已取消', false, 409)
    }
    const normalizedUid = recordUid.trim()
    const textFormat = options.textFormat === 'markdown' ? 'markdown' as const : undefined
    const normalizedText = options.excerpt || textFormat === 'markdown' ? textContent : textContent.trim()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalizedUid)) {
      throw new ArkmePluginError('record-uid-invalid', '写入标识无效，请重试', false)
    }
    if (normalizedText.trim() === '') {
      throw new ArkmePluginError('record-text-empty', '请输入要发给自己的内容', false)
    }
    if (normalizedText.length > this.runtime.config.maxTextLength) {
      throw new ArkmePluginError(
        'record-text-too-long',
        `内容不能超过 ${this.runtime.config.maxTextLength} 个字符`,
        false,
      )
    }
    const excerpt = readRecordExcerpt(options.excerpt,normalizedText)
    if(options.excerpt && !excerpt)throw new ArkmePluginError('self-note-invalid','摘录结构无效，未发送',false,400)
    const previous=(await this.runtime.stateStore.listPending(session.userId)).find(p=>p.recordUid===normalizedUid)
    options.signal?.throwIfAborted()
    if(previous){
      const changedExcerptTime = excerpt !== undefined && options.sendAtMillis !== undefined
        && previous.sendAtMillis !== options.sendAtMillis
      if(previous.textContent!==normalizedText || (previous.textFormat ?? 'plain') !== (textFormat ?? 'plain') || JSON.stringify(previous.excerpt)!==JSON.stringify(excerpt) || changedExcerptTime) {
        throw new ArkmePluginError('record-intent-conflict','发送内容已冻结，请核对原请求',false,409)
      }
      return await this.sendPending(session, previous, {
        allowRefreshStaleSendAt: options.sendAtMillis === undefined,
        isFrozenRetry: true,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
    }
    const now = options.sendAtMillis ?? Date.now()
    const recordDurationMillis = Math.max(0, Math.trunc(options.recordDurationMillis ?? 0))
    const captureContext = normalizedRecordCaptureContext(options.captureContext)
    const pending: ArkmePendingWrite = {
      recordUid: normalizedUid,
      textContent: normalizedText,
      ...(textFormat === undefined ? {} : { textFormat }),
      ...(excerpt?{excerpt}:{}),
      createdAtMillis: now,
      sendAtMillis: now,
      attempts: 0,
      ...(recordDurationMillis === 0 ? {} : { recordDurationMillis }),
      ...(captureContext === undefined ? {} : { captureContext }),
    }
    await this.runtime.stateStore.putPending(session.userId, pending)
    return await this.sendPending(session, pending)
  }

  async createTextForConversation(
    recordUid: string,
    textContent: string,
    options: { expectedUserId?: number; recordDurationMillis?: number; captureContext?: ArkmeRecordCaptureContext; excerpt?:RecordExcerpt; sendAtMillis?:number; signal?:AbortSignal; textFormat?: 'plain' | 'markdown' } = {},
  ): Promise<ArkmeConversationWriteResult> {
    try {
      const result = await this.createText(recordUid, textContent, options)
      return { ...result, localState: 'synced' }
    } catch (error) {
      if (error instanceof ArkmePluginError && error.code === 'record-intent-conflict') throw error
      const session = await this.runtime.requireSession()
      if (options.expectedUserId !== undefined && options.expectedUserId !== session.userId) throw error
      const normalizedUid = recordUid.trim()
      const textFormat = options.textFormat === 'markdown' ? 'markdown' as const : undefined
      const normalizedText = options.excerpt || textFormat === 'markdown' ? textContent : textContent.trim()
      const pending = (await this.runtime.stateStore.listPending(session.userId))
        .find(item => item.recordUid === normalizedUid)
      if (pending === undefined
        || pending.textContent !== normalizedText
        || (pending.textFormat ?? 'plain') !== (textFormat ?? 'plain')) throw error
      return {
        recordUid: normalizedUid,
        status: 0,
        localState: 'failed',
        error: pending.lastError ?? safeFailureMessage(error),
      }
    }
  }

  async createDSHAgentInputText(
    recordUid: string,
    textContent: string,
    sendAtMillis: number,
  ): Promise<ArkmeCreateTextResult> {
    const session = await this.runtime.requireSession()
    const normalizedUid = recordUid.trim()
    const normalizedText = textContent.trim()
    const normalizedSendAt = Math.max(0, Math.trunc(sendAtMillis))
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalizedUid)) {
      throw new ArkmePluginError('record-uid-invalid', '写入标识无效，请重试', false)
    }
    if (normalizedText === '') {
      throw new ArkmePluginError('record-text-empty', '请输入要发给自己的内容', false)
    }
    if (normalizedText.length > this.runtime.config.maxTextLength) {
      throw new ArkmePluginError(
        'record-text-too-long',
        `内容不能超过 ${this.runtime.config.maxTextLength} 个字符`,
        false,
      )
    }
    const data = await this.runtime.authenticatedPost<Record<string, unknown>>(
      '/api/v1/records/dsh-agent-input/create',
      {
        record_uid: normalizedUid,
        template_kind: 1,
        title: '',
        text_content: normalizedText,
        send_at: normalizedSendAt > 0 ? normalizedSendAt : Date.now(),
      },
      session,
      undefined,
      {
        scope: this.runtime.requestScope(session.userId),
        key: `dsh-agent-input:${normalizedUid}`,
      },
    )
    // The facade refreshes the Record projection; persisting input is not an account transition.
    return {
      recordUid: stringValue(data.record_uid) || normalizedUid,
      status: numberValue(data.status),
    }
  }

  async createFileAssetsForConversation(
    recordUid: string,
    textContent: string,
    assets: readonly ArkmeUploadedAsset[],
  ): Promise<ArkmeCreateFileAssetRecordResult> {
    const session = await this.runtime.requireSession()
    const normalizedUid = recordUid.trim()
    const normalizedText = textContent.trim()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalizedUid)) {
      throw new ArkmePluginError('record-uid-invalid', '写入标识无效，请重试', false)
    }
    if (assets.length === 0 || assets.length > 20 || normalizedText.length > this.runtime.config.maxTextLength) {
      throw new ArkmePluginError('record-file-assets-invalid', '附件内容为空、过长或数量超限', false)
    }
    for (const asset of assets) {
      if (!/^[A-Za-z0-9._:-]{8,256}$/.test(asset.fileAssetUid) || asset.fileName.trim() === ''
        || asset.fileName.length > 255 || !Number.isSafeInteger(asset.size) || asset.size <= 0
        || ![1, 2, 3, 4].includes(asset.fileKind)) {
        throw new ArkmePluginError('record-file-asset-invalid', '附件资产参数无效', false)
      }
    }
    const hashTags = arkmeHashTagPayload(normalizedText)
    const senderSnapshot = await this.currentSenderSnapshot?.(session)
    const data = await this.createPersonalRecord<Record<string, unknown>>(
      '/api/v1/records/create',
      {
        record_uid: normalizedUid,
        template_kind: 2,
        display_kind: 0,
        title: '',
        text_content: normalizedText,
        ...(senderSnapshot === undefined ? {} : { sender_snapshot: senderSnapshot }),
        content_payload: {
          payload_kind: 2,
          schema_version: 1,
          text_state: normalizedText === '' ? 3 : 1,
          ...(hashTags.length === 0 ? {} : { hash_tags: hashTags }),
          media_refs: assets.map((asset, index) => ({
            file_asset_uid: asset.fileAssetUid,
            content_file_role: 1,
            render_role: 1,
            sort_order: index,
            file_name: asset.fileName,
            ...(asset.durationSec && Number.isFinite(asset.durationSec) && asset.durationSec > 0 ? { duration_sec: Math.round(asset.durationSec) } : {}),
          })),
        },
        send_at: Date.now(),
      },
      session,
    )
    const result = {
      recordUid: stringValue(data.record_uid).trim() || normalizedUid,
      status: numberValue(data.status),
    }
    await this.syncCreatedRecordTags(result.recordUid, normalizedText, session.userId)
    return result
  }

  async createExtensionForConversation(
    parentRecordUid: string,
    recordUid: string,
    textContent: string,
    assets: readonly ArkmeUploadedAsset[] = [],
    textFormat?: 'plain' | 'markdown',
    quote?: ArkmeMessageQuote,
    mentionMetadata?: Record<string, unknown>,
 thoughtReplyRef?: string,
  ): Promise<ArkmeConversationWriteResult & { localState: 'synced' }> {
    const session = await this.runtime.requireSession()
    const normalizedParentUid = parentRecordUid.trim()
    const normalizedUid = recordUid.trim()
    const normalizedText = textFormat === 'markdown' ? textContent : textContent.trim()
    if (normalizedParentUid === '' || normalizedParentUid === normalizedUid
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalizedUid)) {
      throw new ArkmePluginError('record-extension-identity-invalid', '延展记录标识无效，请重试', false)
    }
    if ((normalizedText === '' && assets.length === 0)
      || normalizedText.length > this.runtime.config.maxTextLength || assets.length > 20) {
      throw new ArkmePluginError('record-file-assets-invalid', '延展内容为空、过长或附件数量超限', false)
    }
    for (const asset of assets) {
      if (!/^[A-Za-z0-9._:-]{8,256}$/.test(asset.fileAssetUid) || asset.fileName.trim() === ''
        || asset.fileName.length > 255 || !Number.isSafeInteger(asset.size) || asset.size <= 0
        || ![1, 2, 3, 4].includes(asset.fileKind)) {
        throw new ArkmePluginError('record-file-asset-invalid', '附件资产参数无效', false)
      }
    }
    const hashTags = textFormat === 'markdown' ? arkmeMarkdownHashTagRanges(normalizedText).map(tag => ({ tag: tag.tag, start_index: tag.startIndex, length: tag.length })) : arkmeHashTagPayload(normalizedText)
    const senderSnapshot = typeof this.forwardProfiles?.cachedProfileForSend === 'function'
      ? currentProfileRecordSnapshot(await this.forwardProfiles.cachedProfileForSend(session.userId))
      : await this.currentSenderSnapshot?.(session)
    const data = await this.createPersonalRecord<Record<string, unknown>>(
      thoughtReplyRef ? '/api/v1/records/extensions/thought-replies/create' : '/api/v1/records/extensions/create',
      {
        parent_record_uid: normalizedParentUid,
 ...(thoughtReplyRef ? { thought_reply_ref:thoughtReplyRef } : {}),
        ...(quote === undefined ? {} : { quote_reply: quote }),
        record_uid: normalizedUid,
        template_kind: assets.length === 0 ? 1 : 2,
        title: '',
        text_content: normalizedText,
        ...(senderSnapshot === undefined ? {} : { sender_snapshot: senderSnapshot }),
        content_payload: {
          payload_kind: assets.length === 0 ? 1 : 2,
          ...(textFormat === undefined ? {} : { text_format: textFormat }),
          schema_version: 1,
          ...(mentionMetadata === undefined ? {} : { mention_metadata: mentionMetadata }),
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
              ...(asset.durationSec && Number.isFinite(asset.durationSec) && asset.durationSec > 0 ? { duration_sec: Math.round(asset.durationSec) } : {}),
            })),
          }),
        },
        send_at: Date.now(),
      },
      session,
      undefined,
      quote === undefined && !thoughtReplyRef ? {} : { trackWriteOutcome: true },
    )
    if ((quote !== undefined || thoughtReplyRef) && data.accepted !== true) {
      throw new ArkmePluginError('message-quote-receipt-missing', '延展提交结果需要核对，请刷新查看，勿重复发送', true, 502, { writeOutcomeUnknown: true })
    }
    const createdRecordUid = stringValue(data.record_uid).trim() || normalizedUid
    const createdParentUid = stringValue(data.parent_record_uid).trim()
    const edgeUid = stringValue(data.edge_uid).trim()
    if (createdRecordUid !== normalizedUid || createdParentUid !== normalizedParentUid || edgeUid === '') {
      throw new ArkmePluginError('record-extension-response-invalid', '延展写入结果无效，请刷新后重试', true, 502)
    }
    await this.syncCreatedRecordTags(createdRecordUid, normalizedText, session.userId, undefined, textFormat)
    return {
      ...(thoughtReplyFromWire(data.thought_reply) ? { thoughtReply:thoughtReplyFromWire(data.thought_reply)! } : {}),
 recordUid: createdRecordUid,
      status: numberValue(data.record_status ?? data.status),
      localState: 'synced',
    }
  }

  async pendingWrites(): Promise<ArkmePendingWrite[]> {
    const session = await this.runtime.requireSession()
    return await this.runtime.stateStore.listPending(session.userId)
  }

  private async syncPendingSendAt(
    userId: number,
    pending: ArkmePendingWrite,
    nextSendAtMillis: number,
  ): Promise<
    | { readonly kind: 'ready'; readonly pending: ArkmePendingWrite }
    | { readonly kind: 'concurrent'; readonly pending: ArkmePendingWrite }
    | { readonly kind: 'gone' }
  > {
    if (nextSendAtMillis === pending.sendAtMillis) {
      return { kind: 'ready', pending }
    }
    if (this.runtime.stateStore.updatePendingSendAt) {
      const updated = await this.runtime.stateStore.updatePendingSendAt(
        userId,
        pending.recordUid,
        pending.sendAtMillis,
        nextSendAtMillis,
      )
      if (updated) return { kind: 'ready', pending: { ...pending, sendAtMillis: nextSendAtMillis } }
      const latest = (await this.runtime.stateStore.listPending(userId))
        .find(item => item.recordUid === pending.recordUid)
      if (latest === undefined) return { kind: 'gone' }
      return { kind: 'concurrent', pending: latest }
    }
    const target = { ...pending, sendAtMillis: nextSendAtMillis }
    await this.runtime.stateStore.putPending(userId, target)
    return { kind: 'ready', pending: target }
  }

  async retryPending(recordUid: string): Promise<ArkmeCreateTextResult> {
    const session = await this.runtime.requireSession()
    const pending = (await this.runtime.stateStore.listPending(session.userId))
      .find(item => item.recordUid === recordUid)
    if (pending === undefined) {
      throw new ArkmePluginError('outbox-entry-not-found', '待重试内容不存在', false, 404)
    }
    return await this.sendPending(session, pending, { allowRefreshStaleSendAt: true, isFrozenRetry: true })
  }

  private async sendPending(
    session: ArkmeSessionCredentials,
    pending: ArkmePendingWrite,
    options?: { allowRefreshStaleSendAt?: boolean; isFrozenRetry?: boolean; signal?: AbortSignal },
  ): Promise<ArkmeCreateTextResult> {
    try {
      const captureContext = pending.captureContext === undefined
        ? undefined
        : arkmeRecordCaptureContextPayload(pending.captureContext)
      const noteStart=pending.excerpt?.note_start??0
      const ownText=pending.textContent.slice(noteStart)
      const textFormat = pending.textFormat === 'markdown' ? 'markdown' as const : 'plain' as const
      const hashTags = textFormat === 'markdown'
        ? arkmeMarkdownHashTagRanges(ownText).map(tag => ({ tag: tag.tag, start_index: tag.startIndex + noteStart, length: tag.length }))
        : arkmeHashTagPayload(ownText).map(tag=>({...tag,start_index:tag.start_index+noteStart}))
      const senderSnapshot = await this.currentSenderSnapshot?.(session)
      const createBody = (sendAt: number) => ({
        record_uid: pending.recordUid,
        template_kind: 1,
        title: '',
        text_content: pending.textContent,
        ...(senderSnapshot === undefined ? {} : { sender_snapshot: senderSnapshot }),
        ...(Math.max(0, Math.trunc(pending.recordDurationMillis ?? 0)) === 0
          ? {}
          : { record_duration_millis: Math.max(0, Math.trunc(pending.recordDurationMillis ?? 0)) }),
        ...(captureContext === undefined || Object.keys(captureContext).length === 0
          ? {}
          : { capture_context: captureContext }),
        ...(textFormat !== 'markdown' && hashTags.length===0 && !pending.excerpt ? {} : {content_payload:{payload_kind:1,schema_version:1,text_state:1,text_format:textFormat,...(hashTags.length?{hash_tags:hashTags}:{}),...(pending.excerpt?{excerpt:pending.excerpt}:{})}}),
        send_at: sendAt,
      })
      const discardStalePending = async (currentPending: ArkmePendingWrite): Promise<void> => {
        await this.runtime.stateStore.discardPending(session.userId, currentPending)
        const remaining = (await this.runtime.stateStore.listPending(session.userId))
          .find(item => item.recordUid === currentPending.recordUid)
        if (remaining !== undefined) {
          await this.runtime.stateStore.discardPending(session.userId, remaining)
        }
      }
      const settleConfirmedOutcome = async (
        currentPending: ArkmePendingWrite,
        outcome: { recordUid: string; status: number; version: number | undefined; sendAtMillis: number },
      ): Promise<ArkmeCreateTextResult> => {
        const activeV1 = isAuthoritativeActiveV1Record(outcome.status, outcome.version)
        if (activeV1) {
          await this.syncCreatedRecordTags(outcome.recordUid, ownText, session.userId, options?.signal, pending.textFormat, noteStart)
          await this.runtime.stateStore.markSynced(session.userId, currentPending.recordUid, outcome.status, outcome.sendAtMillis)
        } else {
          // Server record has been edited (v2+) or deleted/purged: remove the stale v0 pending
          // row and reconcile disk self_feed_rows so offline reopen cannot resurface stale v1.
          await discardStalePending(currentPending)
          reconcileSelfFeedSuperseded(this.runtime, session.userId, outcome.recordUid, outcome.status, outcome.version)
        }
        return {
          recordUid: outcome.recordUid,
          status: outcome.status,
          sendAtMillis: outcome.sendAtMillis,
          ...(outcome.version === undefined ? {} : { recordVersion: outcome.version }),
          ...(activeV1 ? {} : { contentSuperseded: true as const }),
        }
      }
      const settleAcceptedReceipt = async (
        currentPending: ArkmePendingWrite,
        receipt: Extract<PersonalRecordWriteReceipt, { state: 'accepted' }>,
        mode: 'precheck' | 'after-rejection' = 'precheck',
      ): Promise<ArkmeCreateTextResult> => {
        const receiptActiveV1 = isAuthoritativeActiveV1Record(receipt.recordStatus, receipt.currentVersion)
        if (receipt.completionStatus === 'completed' && !receiptActiveV1) {
          return await settleConfirmedOutcome(currentPending, {
            recordUid: currentPending.recordUid,
            status: receipt.recordStatus,
            version: receipt.currentVersion,
            sendAtMillis: receipt.acceptedAt,
          })
        }
        const goneReceiptResult = (): ArkmeCreateTextResult => {
          if (!receiptActiveV1) {
            reconcileSelfFeedSuperseded(this.runtime, session.userId, currentPending.recordUid, receipt.recordStatus, receipt.currentVersion)
          }
          return {
            recordUid: currentPending.recordUid,
            status: receipt.recordStatus,
            sendAtMillis: receipt.acceptedAt,
            recordVersion: receipt.currentVersion,
            ...(receiptActiveV1 ? {} : { contentSuperseded: true as const }),
          }
        }
        if (!receiptActiveV1) {
          // Record was edited or deleted while completion is still pending; do not replay v1 create.
          throw new ArkmePluginError('record-send-completion-pending', '记录已受理，服务端正在补齐同步，请稍后重试', true, 409)
        }
        // After a 40001 create rejection on an active v1 record, only replay when send_at actually
        // differed (e.g. a >5m refresh race). If the exact acceptedAt was already rejected, it is
        // a genuine body/origin/validation conflict that must never be settled from receipt alone.
        if (mode === 'after-rejection' && currentPending.sendAtMillis === receipt.acceptedAt) {
          throw new ArkmePluginError('record-create-conflict-unverified', '原快记内容冲突，未结案', false, 409)
        }
        let synced = await this.syncPendingSendAt(session.userId, currentPending, receipt.acceptedAt)
        if (synced.kind === 'gone') {
          return goneReceiptResult()
        }
        if (synced.kind === 'concurrent' && synced.pending.sendAtMillis !== receipt.acceptedAt) {
          synced = await this.syncPendingSendAt(session.userId, synced.pending, receipt.acceptedAt)
          if (synced.kind === 'gone') {
            return goneReceiptResult()
          }
        }
        let replayed: Record<string, unknown>
        try {
          replayed = await this.createPersonalRecord<Record<string, unknown>>(
            '/api/v1/records/create',
            createBody(receipt.acceptedAt),
            session,
            options?.signal,
            { omitSelfRoleSnapshot: true },
          )
        } catch (replayError) {
          if (!isRecordCreateRejection(replayError)) throw replayError
          let refreshedReceipt: PersonalRecordWriteReceipt
          try {
            refreshedReceipt = await readPersonalRecordWriteReceipt(this.runtime, session, currentPending.recordUid, options?.signal)
          } catch {
            throw replayError
          }
          if (refreshedReceipt.state === 'accepted') {
            const refreshedActiveV1 = isAuthoritativeActiveV1Record(refreshedReceipt.recordStatus, refreshedReceipt.currentVersion)
            if (refreshedReceipt.completionStatus === 'completed' && !refreshedActiveV1) {
              return await settleConfirmedOutcome(synced.pending, {
                recordUid: currentPending.recordUid,
                status: refreshedReceipt.recordStatus,
                version: refreshedReceipt.currentVersion,
                sendAtMillis: refreshedReceipt.acceptedAt,
              })
            }
            if (!refreshedActiveV1) {
              throw new ArkmePluginError('record-send-completion-pending', '记录已受理，服务端正在补齐同步，请稍后重试', true, 409)
            }
          }
          throw replayError
        }
        return await settleConfirmedOutcome(synced.pending, {
          recordUid: stringValue(replayed.record_uid) || currentPending.recordUid,
          status: numberValue(replayed.status) || receipt.recordStatus,
          version: parsePositiveRecordInt(replayed.version),
          sendAtMillis: parsePositiveRecordInt(replayed.send_at) ?? receipt.acceptedAt,
        })
      }

      let effectivePending = pending
      let refreshedSendAt = effectivePending.sendAtMillis !== effectivePending.createdAtMillis
      const now = Date.now()
      const needsReceiptPrecheck = options?.allowRefreshStaleSendAt === true
        && effectivePending.excerpt?.kind !== 'forward'
        && (
          now - effectivePending.createdAtMillis > STALE_PERSONAL_SEND_AT_MS
          || now - effectivePending.sendAtMillis > STALE_PERSONAL_SEND_AT_MS
          || effectivePending.sendAtMillis !== effectivePending.createdAtMillis
        )
      if (needsReceiptPrecheck) {
        const receipt = await readPersonalRecordWriteReceipt(this.runtime, session, effectivePending.recordUid, options.signal)
        if (receipt.state === 'accepted') {
          return await settleAcceptedReceipt(effectivePending, receipt, 'precheck')
        }
        if (receipt.state === 'not_accepted' && Date.now() - effectivePending.sendAtMillis > STALE_PERSONAL_SEND_AT_MS) {
          const synced = await this.syncPendingSendAt(session.userId, effectivePending, Date.now())
          if (synced.kind === 'gone') {
            throw new ArkmePluginError('outbox-entry-not-found', '待重试内容不存在', false, 404)
          }
          effectivePending = synced.pending
          if (effectivePending.sendAtMillis !== pending.sendAtMillis) refreshedSendAt = true
        }
      }

      let confirmedSendAt = effectivePending.sendAtMillis
      let data: Record<string, unknown>
      try {
        data = await this.createPersonalRecord<Record<string, unknown>>(
          '/api/v1/records/create',
          createBody(effectivePending.sendAtMillis),
          session,
          options?.signal,
        )
      } catch (error) {
        // Forwarded excerpts must keep their immutable command receipt and send time.
        // Only verified frozen retries (persisted pending row matching the original command) or
        // non-forward excerpts may reconcile a 40001 rejection against /records/receipt/get;
        // brand-new create calls never turn a payload/target conflict into synced.
        const canReconcile = effectivePending.excerpt?.kind !== 'forward'
          && (Boolean(effectivePending.excerpt) || (options?.isFrozenRetry === true && (refreshedSendAt || isRecordStaleVersionError(error))))
        if (!canReconcile || !isRecordCreateRejection(error)) throw error
        let receipt: PersonalRecordWriteReceipt
        try {
          receipt = await readPersonalRecordWriteReceipt(this.runtime, session, effectivePending.recordUid, options?.signal)
        } catch {
          throw error
        }
        if (receipt.state === 'accepted') {
          try {
            return await settleAcceptedReceipt(effectivePending, receipt, 'after-rejection')
          } catch (settleError) {
            if (settleError instanceof ArkmePluginError && settleError.code === 'record-create-conflict-unverified') {
              throw error
            }
            throw settleError
          }
        }
        if (receipt.state === 'not_accepted' || !effectivePending.excerpt) throw error
        // Legacy server without /api/v1/records/receipt/get: keep conservative detail reconciliation for non-forward excerpts.
        let existing: Record<string, unknown>
        try {
          existing = await this.runtime.authenticatedPost<Record<string, unknown>>(
            '/api/v1/records/detail',
            { record_uid: effectivePending.recordUid },
            session,
            options?.signal,
            { bypassCache: true, cacheMs: 0, lane: 'interactive-read' },
          )
        } catch {
          throw error
        }
        const core=objectValue(existing.record_core),excerpt=readRecordExcerpt(objectValue(core.content_payload).excerpt,stringValue(core.text_content))
        if(core.record_uid!==effectivePending.recordUid||Number(core.owner_user_id)!==session.userId||Number(core.status)!==1||Number(core.content_access_state??existing.content_access_state)!==1||arkmePrivacyLockedRecord(existing)||core.text_content!==effectivePending.textContent||JSON.stringify(excerpt)!==JSON.stringify(effectivePending.excerpt))throw error
        const at=Number(core.send_at)
        if(!Number.isSafeInteger(at)||at<=0)throw error
        confirmedSendAt = at
        const synced = await this.syncPendingSendAt(session.userId, effectivePending, at)
        if (synced.kind === 'gone') {
          const detailStatus = numberValue(core.status) || 1
          const detailVersion = parsePositiveRecordInt(core.version)
          const detailActiveV1 = isAuthoritativeActiveV1Record(detailStatus, detailVersion)
          if (!detailActiveV1) {
            reconcileSelfFeedSuperseded(this.runtime, session.userId, effectivePending.recordUid, detailStatus, detailVersion)
          }
          return {
            recordUid: effectivePending.recordUid,
            status: detailStatus,
            sendAtMillis: at,
            ...(detailVersion === undefined ? {} : { recordVersion: detailVersion }),
            ...(detailActiveV1 ? {} : { contentSuperseded: true as const }),
          }
        }
        data = { record_uid: effectivePending.recordUid, status: core.status, version: core.version, send_at: at }
      }
      return await settleConfirmedOutcome(effectivePending, {
        recordUid: stringValue(data.record_uid) || effectivePending.recordUid,
        status: numberValue(data.status),
        version: parsePositiveRecordInt(data.version),
        sendAtMillis: parsePositiveRecordInt(data.send_at) ?? confirmedSendAt,
      })
    } catch (error) {
      if (error instanceof ArkmePluginError && error.code === 'outbox-entry-not-found') {
        throw error
      }
      if (pending.excerpt?.kind === 'forward' && isRecordCreateRejection(error)) {
        await this.runtime.stateStore.discardPending(session.userId, pending)
      } else {
        await this.runtime.stateStore.markAttempt(session.userId, pending.recordUid, safeFailureMessage(error))
      }
      throw error
    }
  }

  recordUid(raw: unknown): string {
    const item = objectValue(raw)
    return stringValue(item.record_uid ?? objectValue(item.record_core).record_uid).trim()
  }

  recordTimelineItem(item: ArkmeSelfRecordItem): ArkmeTimelineItem {
    const excerptQuote=item.status===1?recordExcerptPresentation(item.excerpt,item.textContent):undefined
    return {
      itemUid: item.recordUid,
      ...(excerptQuote?{localSelfQuote:excerptQuote}:{}),
      ...(item.selfRole === undefined ? {} : { selfRole: item.selfRole }),
      ...(item.hasManualEdit === undefined ? {} : { hasManualEdit: item.hasManualEdit }),
      senderName: item.senderName || '我',
      avatarSnapshot: true,
      ...(item.senderNameSnapshot === undefined ? {} : { senderNameSnapshot: item.senderNameSnapshot }),
      ...(item.avatarRef === undefined ? {} : { avatarRef: item.avatarRef }),
      isMe: true,
      sendAtMillis: item.sendAtMillis,
      title: item.title,
      textContent: item.textContent,
      textFormat: item.textFormat ?? 'plain',
      status: item.status,
      templateKind: item.templateKind,
      version: item.version,
      ...(item.version === undefined ? {} : { recordVersion: item.version }),
      ...(item.displayKind === undefined ? {} : { displayKind: item.displayKind }),
      ...(item.contentBlocks === undefined ? {} : { contentBlocks: item.contentBlocks }),
      ...(item.forwardRecords === undefined ? {} : { forwardRecords: item.forwardRecords }),
      ...(item.extensionParentRecordUid === undefined ? {} : { extensionParentRecordUid: item.extensionParentRecordUid }),
      ...(item.extensionParent === undefined ? {} : { extensionParent: item.extensionParent }),
      ...(item.mediaUnavailable === true ? { mediaUnavailable: true } : {}),
    }
  }

  private recordExtensionProjection(
    raw: unknown,
    viewerUserId: number,
  ): Pick<ArkmeTimelineItem, 'extensionParentRecordUid' | 'extensionParent'> | undefined {
    const item = objectValue(raw)
    const core = objectValue(item.record_core)
    const edge = objectValue(item.extension_edge ?? core.extension_edge)
    const quoteProjection = projectedMessageQuote(edge.quote_reply ?? item.quote_reply ?? core.quote_reply, edge.quote_reply_state ?? item.quote_reply_state ?? core.quote_reply_state)
    const preview = objectValue(
      item.extension_parent_preview ?? item.extensionParentPreview
        ?? core.extension_parent_preview ?? core.extensionParentPreview,
    )
    const previewRecord = objectValue(preview.record ?? preview.record_core ?? preview.recordCore)
    const previewPayload = objectValue(previewRecord.payload)
    const parentRecordUid = stringValue(
      item.parent_record_uid ?? item.parentRecordUid
        ?? item.parent_extend_record_uid ?? item.parentExtendRecordUid
        ?? core.parent_record_uid ?? core.parentRecordUid
        ?? core.parent_extend_record_uid ?? core.parentExtendRecordUid
        ?? edge.parent_record_uid ?? edge.parentRecordUid,
    ).trim()
    if (parentRecordUid === '') return undefined
    const previewRecordUid = stringValue(
      previewRecord.record_uid ?? previewRecord.recordUid ?? previewPayload.record_uid ?? previewPayload.recordUid,
    ).trim()
    if (previewRecordUid === '' || previewRecordUid !== parentRecordUid) {
      return { extensionParentRecordUid: parentRecordUid, ...(quoteProjection.quoteState === undefined ? {} : { extensionParent: { itemUid: parentRecordUid, senderName: '我', title: '', textContent: '', ...quoteProjection } }) }
    }
    return {
      extensionParentRecordUid: parentRecordUid,
      extensionParent: {
        ...quoteProjection,
        itemUid: parentRecordUid,
        senderName: selfRoleSnapshotFromCloud(previewRecord.self_role_snapshot)?.name || stringValue(
          previewRecord.nickname ?? previewRecord.nick_name
            ?? preview.nickname ?? preview.nick_name,
        ).trim() || '我',
        title: quoteProjection.quoteState === 'unavailable' ? '' : stringValue(previewRecord.title ?? previewPayload.title),
        textContent: quoteProjection.quoteState === 'unavailable' ? '' : stringValue(
          previewRecord.text_content ?? previewRecord.textContent
            ?? previewPayload.text_content ?? previewPayload.textContent,
        ),
        contentBlocks: quoteProjection.quoteState === 'unavailable' ? [] : this.media.richContentBlocks({ ...preview, record_core: previewRecord }, viewerUserId),
      },
    }
  }

  async hydrateForwardAvatars(raw: unknown, viewerUserId: number, item: Pick<ArkmeTimelineItem, 'forwardRecords' | 'sendAtMillis'>): Promise<void> {
    if (item.forwardRecords === undefined || this.forwardProfiles === undefined
      || item.forwardRecords.items.every(value => value.sourceType === 'long_recording_segments')) return
    item.forwardRecords = await projectForwardRecordsWithAvatars(this.media.recordContentPayload(raw), viewerUserId,
      item.sendAtMillis, this.media, this.forwardProfiles) ?? item.forwardRecords
  }

  recordTimelineItemFromRaw(
    raw: unknown,
    userId: number,
    options: { displayItems?: unknown[]; mediaUnavailable?: boolean; selfTopic?: ArkmeTimelineItem['selfTopic']; isMe?: boolean } = {},
  ): ArkmeTimelineItem {
    const item = objectValue(raw)
    const core = objectValue(item.record_core)
    const extensionProjection = this.recordExtensionProjection(raw, userId)
    const forwardRecords = projectRecordRecordingForward(item.content_payload ?? core.content_payload)
      ?? projectForwardRecordsPreview(objectValue(item.content_payload ?? core.content_payload), userId,
        numberValue(item.send_at ?? core.send_at), this.media)
    const contentBlocks = this.media.richContentBlocks(raw, userId, options.displayItems)
    const callRecord = projectCallRecord(raw, userId)
    const localSelfQuote = (options.isMe ?? numberValue(item.creator_user_id ?? item.owner_user_id ?? core.creator_user_id ?? core.owner_user_id) === userId) && numberValue(item.status ?? core.status) === 1
      ? this.runtime.stateStore?.selfNoteQuotes?.project(`${this.runtime.config.environment}:${userId}`,
        stringValue(item.record_uid ?? core.record_uid).trim(), stringValue(item.text_content ?? core.text_content)) : undefined
    const excerptQuote=recordExcerptPresentation(objectValue(item.content_payload??core.content_payload).excerpt,stringValue(item.text_content??core.text_content))??localSelfQuote
    return {
      ...(excerptQuote?{localSelfQuote:excerptQuote}:{}),
      ...(Number.isSafeInteger(Number(item.owner_user_id??core.owner_user_id??userId))&&Number(item.owner_user_id??core.owner_user_id??userId)>0?{excerptSource:{kind:'record' as const,record_uid:stringValue(item.record_uid??core.record_uid),owner_user_id:Number(item.owner_user_id??core.owner_user_id??userId)}}:{}),
      itemUid: stringValue(item.record_uid ?? core.record_uid).trim(),
      ...recordSenderSnapshot(raw),
      ...cloudSelfRolePresentation(item.self_role_snapshot ?? core.self_role_snapshot),
      isMe: options.isMe ?? numberValue(item.creator_user_id ?? item.owner_user_id ?? core.creator_user_id ?? core.owner_user_id) === userId,
      ...(callRecord === undefined ? {} : { callRecord }),
      sendAtMillis: numberValue(item.send_at ?? core.send_at),
      title: stringValue(item.title ?? core.title),
      textContent: stringValue(item.text_content ?? core.text_content),
      textFormat: arkmeRecordTextFormat(item),
      status: numberValue(item.status ?? core.status),
      templateKind: numberValue(item.template_kind ?? core.template_kind),
      displayKind: numberValue(item.display_kind ?? core.display_kind),
      version: numberValue(item.version ?? core.version),
      recordVersion: numberValue(item.record_core === undefined ? item.version : core.version),
      ...(numberValue(item.archive_revision ?? core.archive_revision) > 0
        ? { archiveRevision: Math.trunc(numberValue(item.archive_revision ?? core.archive_revision)) }
        : {}),
      ...(recordManualEditFact(raw) === undefined ? {} : { hasManualEdit: recordManualEditFact(raw) }),
      updateAtMillis: numberValue(item.update_at ?? core.update_at),
      recordDurationMillis: numberValue(item.record_duration_millis ?? core.record_duration_millis),
      editDurationMillis: numberValue(item.edit_duration_millis ?? core.edit_duration_millis),
      contentBlocks,
      ...(forwardRecords === undefined ? {} : { forwardRecords }),
      ...(extensionProjection === undefined ? {} : extensionProjection),
      ...(options.selfTopic === undefined ? {} : { selfTopic: options.selfTopic }),
      ...(options.mediaUnavailable === true || this.media.recordMediaUnavailable(raw, contentBlocks) ? { mediaUnavailable: true } : {}),
      ...(this.media.recordMediaUnavailable(raw, contentBlocks, true) ? { attachmentSnapshotUnavailable: true } : {}),
    }
  }

  recordItem(
    raw: unknown,
    userId?: number,
    options: { displayItems?: unknown[]; mediaUnavailable?: boolean } = {},
  ): ArkmeSelfRecordItem | undefined {
    const item = objectValue(raw)
    const core = objectValue(item.record_core)
    const recordUid = stringValue(item.record_uid ?? core.record_uid).trim()
    if (recordUid === '') return undefined
    const extensionProjection = userId === undefined ? undefined : this.recordExtensionProjection(raw, userId)
    const forwardRecords = projectRecordRecordingForward(item.content_payload ?? core.content_payload)
      ?? (userId === undefined ? undefined : projectForwardRecordsPreview(
        objectValue(item.content_payload ?? core.content_payload), userId, numberValue(item.send_at ?? core.send_at), this.media))
    const contentBlocks = userId === undefined ? undefined : this.media.richContentBlocks(raw, userId, options.displayItems)
    const excerpt = readRecordExcerpt(objectValue(item.content_payload ?? core.content_payload).excerpt,stringValue(item.text_content ?? core.text_content))
    return {
      recordUid,
      ...(excerpt?{excerpt}:{}),
      ...recordSenderSnapshot(raw),
      ...cloudSelfRolePresentation(item.self_role_snapshot ?? core.self_role_snapshot),
      sendAtMillis: numberValue(item.send_at ?? core.send_at),
      title: stringValue(core.title),
      textContent: stringValue(core.text_content),
      textFormat: arkmeRecordTextFormat(core),
      templateKind: numberValue(core.template_kind),
      status: numberValue(core.status),
      version: numberValue(core.version),
      creationSource: recordCreationSource(raw),
      ...(recordManualEditFact(raw) === undefined ? {} : { hasManualEdit: recordManualEditFact(raw) }),
      displayKind: numberValue(item.display_kind ?? core.display_kind),
      ...(forwardRecords === undefined ? {} : { forwardRecords }),
      ...(contentBlocks === undefined ? {} : { contentBlocks }),
      ...(extensionProjection === undefined ? {} : extensionProjection),
      ...(options.mediaUnavailable === true || (contentBlocks !== undefined && this.media.recordMediaUnavailable(raw, contentBlocks)) ? { mediaUnavailable: true } : {}),
    }
  }

  isDSHAgentInput(raw: unknown): boolean {
    return isDSHAgentInputRecord(raw)
  }

  isPrivacyLocked(raw: unknown): boolean {
    return arkmePrivacyLockedRecord(raw)
  }

  async syncHistory(maxPages = 20, signal?: AbortSignal): Promise<{ pages: number; complete: boolean }> {
    const pageCap = Math.min(20, Math.max(1, Math.trunc(maxPages)))
    await this.refreshLatest()
    let snapshot = await this.cachedSnapshot()
    let pages = 0
    while (snapshot.hasMore && snapshot.nextCursor !== undefined && pages < pageCap) {
      if (signal?.aborted === true) throw new Error('Arkme历史同步已取消')
      await this.list(50, snapshot.nextCursor)
      pages += 1
      snapshot = await this.cachedSnapshot()
    }
    return { pages, complete: !snapshot.hasMore }
  }
}

function cloudSelfRolePresentation(value: unknown): { selfRole?: import('../types.js').ArkmeSelfRoleSnapshot } { const selfRole = selfRoleSnapshotFromCloud(value); return selfRole === undefined ? {} : { selfRole } }
