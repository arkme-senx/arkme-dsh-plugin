// PARITY_SPEC: docs/feature-parity/recording-import-time-zone.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { recordingTimeZone } from '../recording-import-time.js'
import { parseRecordingDelivery } from '../recording-delivery.js'
import { localRecordingDevice, pcImportChannelDevice } from '../recording-device.js'
import { deriveDesktopDeviceUid, parseRawRecordingOrigin } from '../recording-origin.js'
import { abortRecordingFileUpload, uploadRecordingFile } from './recording-file-upload.js'
import { assertRecordingImportBatchActive } from '../recording-import-contract.js'
import { RECORDING_IMPORT_CONTRACT_VERSION } from '../recording-workflow-contract.js'
import { recordingBatchOffset } from '../recording-import-identity.js'
import {
  RecordingImportContractError,
  type RecordingImportBusinessState,
  type RecordingImportBusinessStatus,
  type RecordingImportJob,
  type RecordingImportOwnerProgress,
  type RecordingImportOwnerSession,
  type RecordingImportOwnerTaskSnapshot,
  type RecordingImportOwnerGateway,
  type RecordingDirectoryUploadedSession,
} from '../recording-import-contract.js'
import type {
  PublicRecordingImportProgress,
  PublicRecordingImportProgressRow,
  RecordingImportDisplayStatus,
  RecordingImportProgressCode,
  RecordingImportProgressStatus,
} from '../recording-import-shared.js'
import { recordingImportFileNameKey } from '../recording-import-shared.js'
import type { RecordingImportGateway } from '../recording-import-coordinator.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import {
  ArkmePluginError,
  objectValue,
  stringValue,
  type ArkmeRemoteRequestOptions,
  type ServiceRuntime,
} from './service.js'

interface RecoveredAudioSession {
  sessionId: string
  finished: boolean
  belongUserId: number | undefined
}

const AUDIO_SESSION_RECOVERY_LIMIT = 500
const AUDIO_IMPORT_DUPLICATE_BATCH_SIZE = 100
const AUDIO_IMPORT_PROGRESS_BATCH_SIZE = 100
const AUDIO_IMPORT_OWNER_PAGE_SIZE = 100
const AUDIO_DIRECTORY_IMPORT_SCAN_LIMIT = 10_000

const IMPORT_PROGRESS_CODES = new Set<RecordingImportProgressCode>([
  'upload',
  'import',
  'voice_recognition',
  'primary_transcript',
  'enhancement_transcript',
])

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function optionalIntegerValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined
}

function nonNegativeIntegerValue(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
}

function wireIntegerValue(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const parsed = Math.trunc(value)
    return Number.isSafeInteger(parsed) ? parsed : 0
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Math.trunc(Number(value))
    if (Number.isSafeInteger(parsed)) return parsed
  }
  return 0
}

function positiveOrZero(value: unknown): number {
  return Math.max(0, wireIntegerValue(value))
}

function importProgressStatus(value: unknown): RecordingImportProgressStatus {
  switch (wireIntegerValue(value)) {
    case 1: return 'pending'
    case 2: return 'processing'
    case 3: return 'completed'
    case 4: return 'partial'
    case 5: return 'failed'
    default: return 'unavailable'
  }
}

function importProgressRow(value: unknown): PublicRecordingImportProgressRow | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  const code = stringValue(raw.code).trim() as RecordingImportProgressCode
  if (!IMPORT_PROGRESS_CODES.has(code)) return undefined
  return {
    code,
    status: importProgressStatus(raw.status),
    startedAtMillis: positiveOrZero(raw.started_at_ms),
    endedAtMillis: positiveOrZero(raw.ended_at_ms),
    durationMillis: positiveOrZero(raw.duration_ms),
    provider: stringValue(raw.provider).trim(),
    model: stringValue(raw.model).trim(),
    modelVersion: stringValue(raw.model_version).trim(),
    modelDurationMillis: positiveOrZero(raw.model_duration_ms),
    nextRelation: stringValue(raw.next_relation).trim(),
    relationDurationMillis: positiveOrZero(raw.relation_duration_ms),
  }
}

function importProgress(value: unknown, observedAtMillis: number): PublicRecordingImportProgress | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  const rows = (Array.isArray(raw.row_ls) ? raw.row_ls : [])
    .map(importProgressRow)
    .filter((row): row is PublicRecordingImportProgressRow => row !== undefined)
  if (rows.length === 0) return undefined
  return {
    status: importProgressStatus(raw.status),
    totalDurationMillis: positiveOrZero(raw.total_duration_ms),
    serverNowMillis: positiveOrZero(raw.server_now_ms),
    observedAtMillis,
    rows,
  }
}

const BUSINESS_STATUS_STATES = new Set<RecordingImportBusinessState>([
  'syncing',
  'incomplete',
  'processing',
  'quota_paused',
  'partial',
  'failed',
  'completed',
])

function parseBusinessStatus(value: unknown): RecordingImportBusinessStatus | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  const state = stringValue(raw.state).trim() as RecordingImportBusinessState
  if (!BUSINESS_STATUS_STATES.has(state)) return undefined
  const rawPercent = optionalIntegerValue(raw.progress_percent)
  const progressPercent = state === 'processing' && rawPercent !== undefined && rawPercent >= 1 && rawPercent <= 95
    ? rawPercent
    : undefined
  return {
    state,
    ...(progressPercent === undefined ? {} : { progressPercent }),
  }
}

function ownerDisplayStatus(values: readonly number[]): RecordingImportOwnerProgress['displayStatus'] {
  const statuses = values.filter(value => Number.isSafeInteger(value) && value >= 1 && value <= 6)
  if (statuses.length === 0) return undefined
  const active = statuses.filter(value => value <= 4)
  if (active.length > 0) {
    if (active.includes(4)) return 'transcribing'
    if (active.includes(2)) return 'speaker-recognizing'
    switch (Math.max(...active)) {
      case 3: return 'transcript-waiting'
      case 1: return 'speaker-waiting'
    }
  }
  const completedCount = statuses.filter(value => value === 5).length
  const failedCount = statuses.filter(value => value === 6).length
  if (completedCount > 0 && failedCount > 0) return 'partial'
  if (failedCount > 0) return 'failed'
  if (completedCount > 0) return 'completed'
  return undefined
}

function ownerSession(value: unknown, viewerUserId: number, includeLongRecordings = false): RecordingImportOwnerSession | undefined {
  const owner = objectValue(value)
  const sessionId = stringValue(owner.id).trim()
  const rawStartAtMillis = optionalIntegerValue(owner.start_at)
  if (!(optionalIntegerValue(owner.source) === 2 || includeLongRecordings && optionalIntegerValue(owner.source) === 1) || sessionId === ''
    || rawStartAtMillis === undefined || rawStartAtMillis < 0) return undefined
  const startAtMillis = rawStartAtMillis
  const durationMillis = optionalIntegerValue(owner.duration)
  const explicitEndAtMillis = owner.end_at === undefined ? 0 : optionalIntegerValue(owner.end_at)
  if (durationMillis === undefined || durationMillis < 0 || explicitEndAtMillis === undefined
    || explicitEndAtMillis < 0) return undefined
  const delivery = parseRecordingDelivery(owner.delivery)
  const origin = parseRawRecordingOrigin(owner.origin)
  const inferredEndAtMillis = startAtMillis + durationMillis
  if (!Number.isSafeInteger(inferredEndAtMillis)) return undefined
  return {
    sessionId,
    ownership: numberValue(owner.belong_usr) === viewerUserId ? 'self' : 'other',
    fileName: stringValue(owner.orig_name).trim(),
    fileSize: nonNegativeIntegerValue(owner.source_size),
    parsedSize: nonNegativeIntegerValue(owner.size),
    durationMillis,
    startAtMillis,
    endAtMillis: explicitEndAtMillis > startAtMillis ? explicitEndAtMillis : inferredEndAtMillis,
    createdAtMillis: nonNegativeIntegerValue(owner.create_at),
    updatedAtMillis: nonNegativeIntegerValue(owner.update_at),
    hasFinishedUpload: owner.has_finish_spk === true,
    ...(typeof owner.has_failed_child === 'boolean' ? { hasFailedChildren: owner.has_failed_child } : {}),
    ...(delivery === undefined ? {} : { delivery }),
    ...(origin === undefined ? {} : { origin }),
  }
}

function remoteFileName(job: RecordingImportJob): string {
  const extension = job.fileName.trim().toLowerCase().match(/\.[^.]+$/)?.[0] ?? ''
  return `arkme_${job.jobId}_0${extension}`
}

export class AudioRecordingImportGateway implements RecordingImportGateway, RecordingImportOwnerGateway {
  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly uploadFile: typeof uploadRecordingFile = uploadRecordingFile,
  ) {}

  async findExistingFileNames(input: {
    viewerUserId: number
    fileNames: readonly string[]
    signal?: AbortSignal
  }): Promise<string[]> {
    const existing: string[] = []
    for (let offset = 0; offset < input.fileNames.length; offset += AUDIO_IMPORT_DUPLICATE_BATCH_SIZE) {
      const batch = input.fileNames.slice(offset, offset + AUDIO_IMPORT_DUPLICATE_BATCH_SIZE)
      const requestedNames = new Set(batch.map(recordingImportFileNameKey))
      const data = await this.authenticatedOwnerPost<unknown>(
        input.viewerUserId,
        '/api/v1/audio/check-exist-same-orig',
        { orig_names: batch },
        input.signal,
      )
      const names = objectValue(data).exist_names
      if (!Array.isArray(names) || names.some(value => typeof value !== 'string'
        || value.trim() === '' || !requestedNames.has(recordingImportFileNameKey(value)))) {
        throw new RecordingImportContractError(
          'recording-import-duplicate-response-invalid', 'Audio 同名录音核对结果无效，请稍后重试', true,
        )
      }
      existing.push(...names.map(value => value.trim()))
    }
    return existing
  }

  async findDirectoryImportSessions(input: {
    viewerUserId: number
    fileNames: readonly string[]
    fromMillis: number
    toMillis: number
    signal?: AbortSignal
  }): Promise<RecordingDirectoryUploadedSession[]> {
    const names = new Set(input.fileNames.map(recordingImportFileNameKey).filter(Boolean))
    if (names.size === 0) return []
    const matches: RecordingDirectoryUploadedSession[] = []
    const seenSessionIds = new Set<string>()
    let offset = 0
    let previousStartAtMillis = input.toMillis
    while (offset < AUDIO_DIRECTORY_IMPORT_SCAN_LIMIT) {
      const data = await this.authenticatedOwnerPost<unknown>(
        input.viewerUserId,
        '/api/v1/audio/get-session-ls',
        { to_stamp: input.toMillis, limit: AUDIO_IMPORT_OWNER_PAGE_SIZE, offset, query_new: false },
        input.signal,
      )
      const rawSessions = objectValue(data).session_ls
      if (!Array.isArray(rawSessions) || rawSessions.length > AUDIO_IMPORT_OWNER_PAGE_SIZE) {
        throw new RecordingImportContractError(
          'recording-import-directory-response-invalid', 'Audio 录音核对列表无效，请稍后重试', true,
        )
      }
      let reachedOlderSession = false
      let newSessionCount = 0
      for (const raw of rawSessions) {
        const row = objectValue(raw)
        const sessionId = stringValue(row.id).trim()
        const startAtMillis = optionalIntegerValue(row.start_at)
        if (sessionId === '' || startAtMillis === undefined || startAtMillis < 0
          || startAtMillis >= input.toMillis || startAtMillis > previousStartAtMillis) {
          throw new RecordingImportContractError(
            'recording-import-directory-response-invalid', 'Audio 录音核对列表无效，请稍后重试', true,
          )
        }
        previousStartAtMillis = startAtMillis
        const alreadySeen = seenSessionIds.has(sessionId)
        seenSessionIds.add(sessionId)
        if (!alreadySeen) newSessionCount += 1
        // Audio's unscoped list is ordered by start_at descending with an exclusive to_stamp.
        if (startAtMillis < input.fromMillis) {
          reachedOlderSession = true
          continue
        }
        if (!names.has(recordingImportFileNameKey(stringValue(row.orig_name)))
          || optionalIntegerValue(row.source) !== 2) continue
        const session = ownerSession(row, input.viewerUserId)
        const belongUserId = optionalIntegerValue(row.belong_usr)
        if (session === undefined || belongUserId === undefined || belongUserId < 0) {
          throw new RecordingImportContractError(
            'recording-import-session-invalid', 'Audio 会话数据无效，无法完成目录录音核对', true,
          )
        }
        if (!alreadySeen) matches.push({
          sessionId: session.sessionId, fileName: session.fileName, fileSize: session.fileSize,
          startAtMillis: session.startAtMillis, durationMillis: session.durationMillis,
          belongUserId, hasFinishedUpload: session.hasFinishedUpload,
        })
      }
      if (rawSessions.length > 0 && newSessionCount === 0) {
        throw new RecordingImportContractError(
          'recording-import-directory-scan-stalled', 'Audio 录音核对分页未推进，请稍后重试', true,
        )
      }
      if (reachedOlderSession || rawSessions.length < AUDIO_IMPORT_OWNER_PAGE_SIZE) return matches
      offset += rawSessions.length
    }
    throw new RecordingImportContractError(
      'recording-import-directory-scan-limit', '录音核对范围过大，请缩小目录范围后重试', true,
    )
  }

  async listOwnerTasks(input: {
    includeLongRecordings?: boolean
    viewerUserId: number
    scope: 'active' | 'completed'
    toMillis: number
    limit: number
    offset: number
    signal?: AbortSignal
  }): Promise<{ tasks: RecordingImportOwnerTaskSnapshot[]; total?: number; hasMore: boolean; nextOffset?: number }> {
    const offset = Math.max(0, Math.trunc(input.offset))
    const limit = Math.max(0, Math.trunc(input.limit))
    if (limit === 0) return { tasks: [], hasMore: false }
    input.signal?.throwIfAborted()
    await this.requireViewerSession(input.viewerUserId)
    // Filter business source in Audio before pagination. Never retain or read
    // the prefix before the requested page, including for Tools/SDK callers.
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(limit) || limit > 500) {
      throw new RecordingImportContractError('recording-import-page-invalid', '录音分页范围无效')
    }
    const data = await this.authenticatedOwnerPost<Record<string, unknown>>(
      input.viewerUserId,
      '/api/v1/audio/get-session-ls',
      {
        to_stamp: Math.trunc(input.toMillis),
        limit,
        offset,
        query_new: false,
        task_scope: input.scope,
        source: input.includeLongRecordings ? 0 : 2,
      },
      input.signal,
    )
    const rawSessions = Array.isArray(data.session_ls) ? data.session_ls : []
    // The file surface includes phone long recordings; voiceprint enrollment never becomes a file.
    const visibleSessions = input.includeLongRecordings ? rawSessions.filter(raw => optionalIntegerValue(objectValue(raw).source) !== 3) : rawSessions
    const serverTotal = optionalIntegerValue(data.total)
    const total = serverTotal !== undefined && serverTotal >= 0 ? serverTotal : rawSessions.length < limit ? offset + rawSessions.length : undefined
    if (rawSessions.length > limit || visibleSessions.some(raw => ownerSession(raw, input.viewerUserId, input.includeLongRecordings) === undefined)) {
      throw new RecordingImportContractError('recording-import-owner-scope-invalid', 'Audio 返回的录音任务范围无效，请稍后重试', true)
    }
    const ownerSessions = visibleSessions
      .map(raw => ({ raw: objectValue(raw), session: ownerSession(raw, input.viewerUserId, input.includeLongRecordings) }))
      .filter((owner): owner is { raw: Record<string, unknown>; session: RecordingImportOwnerSession } =>
        owner.session !== undefined)
    const ownerSnapshots = ownerSessions.map(({ raw, session: owner }) => {
      if (typeof raw.has_done_child !== 'boolean') {
        throw new RecordingImportContractError(
          'recording-import-owner-completion-unavailable',
          'Audio 暂未返回录音处理终态，请稍后重试',
          true,
        )
      }
      const processingCompleted = raw.has_done_child
      if ((input.scope === 'completed') !== processingCompleted) {
        throw new RecordingImportContractError(
          'recording-import-owner-scope-invalid',
          'Audio 返回的录音任务范围无效，请稍后重试',
          true,
        )
      }
      return { session: owner, processingCompleted }
    })
    const sessionsWithProgress = ownerSnapshots
    let progress = new Map<string, RecordingImportOwnerProgress>()
    if (sessionsWithProgress.length > 0) {
      try {
        progress = await this.loadOwnerProgressForSession({
          viewerUserId: input.viewerUserId,
          sessionIds: sessionsWithProgress.map(task => task.session.sessionId),
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        })
      } catch (error) {
        if (input.signal?.aborted === true || this.isAccountMismatch(error)) throw error
        /* Processing details are optional enrichment; owner task scope remains authoritative. */
      }
    }
    const tasks = sessionsWithProgress.map(task => {
      const ownerProgress = progress.get(task.session.sessionId)
      return {
        ...task,
        ...(ownerProgress === undefined ? {} : { progress: ownerProgress }),
      }
    })
    input.signal?.throwIfAborted()
    await this.requireViewerSession(input.viewerUserId)
    return {
      tasks,
      ...(total === undefined ? {} : { total }),
      hasMore: rawSessions.length === limit && (total === undefined || offset + rawSessions.length < total),
      ...(input.includeLongRecordings ? { nextOffset: offset + rawSessions.length } : {}),
    }
  }

  async loadOwnerSession(input: {
    viewerUserId: number
    sessionId: string
    signal?: AbortSignal
  }): Promise<RecordingImportOwnerSession> {
    const normalized = input.sessionId.trim()
    if (normalized === '') {
      throw new RecordingImportContractError('recording-import-session-invalid', 'Audio 会话引用无效')
    }
    const data = await this.authenticatedOwnerPost<Record<string, unknown>>(
      input.viewerUserId,
      '/api/v1/audio/get-session-by-id',
      { session_id: normalized },
      input.signal,
    )
    const owner = ownerSession(data, input.viewerUserId)
    if (owner === undefined || owner.sessionId !== normalized) {
      throw new RecordingImportContractError('recording-import-session-invalid', 'Audio 会话数据无效', true)
    }
    return owner
  }

  async loadOwnerProgressForSession(input: {
    viewerUserId: number
    sessionIds: readonly string[]
    signal?: AbortSignal
    lane?: 'interactive-read' | 'background-read'
  }): Promise<Map<string, RecordingImportOwnerProgress>> {
    const normalized = [...new Set(input.sessionIds.map(value => value.trim()).filter(value => value !== ''))]
    if (normalized.length === 0) return new Map()
    const result = new Map<string, RecordingImportOwnerProgress>()
    for (let offset = 0; offset < normalized.length; offset += AUDIO_IMPORT_PROGRESS_BATCH_SIZE) {
      const batch = normalized.slice(offset, offset + AUDIO_IMPORT_PROGRESS_BATCH_SIZE)
      const data = await this.authenticatedOwnerPost<Record<string, unknown>>(
        input.viewerUserId,
        '/api/v1/audio/get-session-deal-status',
        { session_ids: batch },
        input.signal,
        { bypassCache: true, ...(input.lane === undefined ? {} : { lane: input.lane }) },
      )
      const observedAtMillis = Date.now()
      for (const raw of Array.isArray(data.item_ls) ? data.item_ls : []) {
        const owner = objectValue(raw)
        const sessionId = stringValue(owner.session_id).trim()
        if (sessionId === '' || !batch.includes(sessionId)) continue
        const statusListAvailable = Array.isArray(owner.child_status_ls)
        const rawStatuses = statusListAvailable ? owner.child_status_ls as unknown[] : []
        const parsedStatuses = rawStatuses.map(child => wireIntegerValue(objectValue(child).status))
        const statusesValid = statusListAvailable && parsedStatuses.every(
          status => status >= 1 && status <= 6,
        )
        const displayStatus = statusesValid ? ownerDisplayStatus(parsedStatuses) : 'unavailable'
        const businessStatus = parseBusinessStatus(owner.business_status)
        const progress = importProgress(owner.import_progress, observedAtMillis)
        result.set(sessionId, {
          ...(businessStatus === undefined ? {} : { businessStatus }),
          ...(displayStatus === undefined ? {} : { displayStatus }),
          ...(rawStatuses.some(child => objectValue(child).quota_status === 'recording_service_unavailable') ? { serviceUnavailable: true } : {}),
          ...(rawStatuses.some(child => objectValue(child).quota_status === 'recording_transcription_quota_exhausted') ? {
            pausedCount: rawStatuses.filter(child => objectValue(child).quota_status === 'recording_transcription_quota_exhausted').length,
            completedCount: parsedStatuses.filter(status => status === 5).length,
          } : {}),
          ...(progress === undefined ? {} : { importProgress: progress }),
        })
      }
    }
    return result
  }

  async updateOwnerSessionStart(input: {
    viewerUserId: number
    sessionId: string
    startAtMillis: number
    timeZone?: string
    signal?: AbortSignal
  }): Promise<void> {
    await this.authenticatedOwnerPost(
      input.viewerUserId,
      '/api/v1/audio/modify-session-start',
      {
        session_id: input.sessionId.trim(),
        start_at: Math.trunc(input.startAtMillis),
        tz_offset: recordingBatchOffset(input.startAtMillis, recordingTimeZone(input.timeZone ?? 'UTC')),
      },
      input.signal,
      { lane: 'write', bypassCache: true },
    )
  }

  async updateOwnerSessionOwnership(input: {
    viewerUserId: number
    sessionId: string
    belongUserId: number
    signal?: AbortSignal
  }): Promise<void> {
    if (input.belongUserId !== 0 && input.belongUserId !== input.viewerUserId) {
      throw new ArkmePluginError('recording-import-owner-invalid', '录音数据归属无效', false)
    }
    await this.authenticatedOwnerPost(
      input.viewerUserId,
      '/api/v1/audio/modify-session-belong-usr',
      { session_id: input.sessionId.trim(), belong_usr: input.belongUserId },
      input.signal,
      { lane: 'write', bypassCache: true },
    )
  }

  async deleteOwnerSession(input: {
    viewerUserId: number
    sessionId: string
    signal?: AbortSignal
  }): Promise<void> {
    await this.authenticatedOwnerPost(
      input.viewerUserId,
      '/api/v1/audio/del-session',
      { session_id: input.sessionId.trim() },
      input.signal,
      { lane: 'write', bypassCache: true },
    )
  }

  async ensureSession(job: RecordingImportJob, signal?: AbortSignal): Promise<string> {
    assertRecordingImportBatchActive(job.batch)
    const task = job.clientTaskId && this.runtime.stateStore?.importTasks
      ? (await this.runtime.stateStore.importTasks(`${this.runtime.config.environment}:${job.userId}`))[job.clientTaskId] : undefined
    const importTaskId = task?.registered ? task.task_id : undefined
    const recovered = (importTaskId || job.createRequestUID) && !job.sessionId ? undefined : await this.recoverSession(job, signal)
    if (recovered !== undefined) return recovered.sessionId

    const existingNames = (job.createRequestUID || task?.createStarted) ? [] : await this.findExistingFileNames({
      viewerUserId: job.userId, fileNames: [job.fileName], ...(signal === undefined ? {} : { signal }),
    })
    if (existingNames.length > 0) {
      throw new RecordingImportContractError('recording-import-duplicate', '已存在同名录音，请更名后重试')
    }
    // Old uncreated file jobs have no trustworthy archival timezone: never guess from this machine.
    const archiveZone = job.timeZone ?? job.batch?.timeZone
    if (!archiveZone && job.recordingKind === 3) throw new RecordingImportContractError('recording-import-zone-required', '旧导入任务缺少归档时区，请确认时间与时区后重新提交')
    const timezoneOffsetMillis = recordingBatchOffset(job.startAtMillis, recordingTimeZone(archiveZone ?? 'UTC'))
    const session = await this.requireJobSession(job)
    // An older Audio accepts unknown JSON fields. Check the alternative recipe
    // before creation so an out-of-order client rollout cannot silently publish
    // the default algorithm as the user's chosen official result.
    if (job.strategy === 'baseline-sd-asr/20261026') {
      const strategies = await this.runtime.authenticatedAudioPost<unknown>('/api/v1/audio/strategies', {}, session, signal, { bypassCache: true })
      if (!Array.isArray(strategies) || !strategies.some(value => value !== null && typeof value === 'object' && value.id === job.strategy)) {
        throw new RecordingImportContractError('recording-strategy-unavailable', '服务器暂不支持所选录音策略，请稍后重试')
      }
    }
    if (importTaskId && this.runtime.stateStore.importTasks) {
      await this.runtime.stateStore.importTasks(`${this.runtime.config.environment}:${job.userId}`, tasks => {
        const current = tasks[importTaskId]
        if (current) current.createStarted = true
      })
    }
    let recordingDevice: import('../recording-snapshot.js').RecordingDevice | undefined
    if (job.recordingKind === 3) {
      // Manual external file import: declare pc_import channel + optional source_tag only;
      // never stamp the uploading Host's ComputerName or device_uid onto imported audio.
      recordingDevice = pcImportChannelDevice(job.sourceTag)
    } else if (job.recordingKind === 1) {
      if (job.remoteClient) {
        // Remote browser direct capture must never inherit the Host server's local machine name/UID.
        recordingDevice = { platform: 'desktop', upload_channel: 'pc_direct' }
      } else {
        const uniqueCode = typeof this.runtime.stateStore?.uniqueCode === 'function'
          ? await this.runtime.stateStore.uniqueCode()
          : undefined
        recordingDevice = await localRecordingDevice({
          ...(uniqueCode ? { deviceUid: deriveDesktopDeviceUid(uniqueCode) } : {}),
          uploadChannel: 'pc_direct',
        })
      }
    }
    // Legacy unspecified recordingKind === 0 omits recording_device so pre-upgrade jobs
    // neither hit InvalidParam on source_tag nor get misclassified as desktop_mic.
    const data = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      job.batch ? '/api/v1/audio/import-batches/new-session' : '/api/v1/audio/new-session',
      {
        source: 2,
        ...(importTaskId ? { import_task_id: importTaskId } : {}),
        ...(job.createRequestUID ? { create_request_uid: job.createRequestUID } : {}),
        ...(job.batch ? { import_batch: { contract_version: RECORDING_IMPORT_CONTRACT_VERSION, batch_id: job.batch.batchId, item_index: job.batch.itemIndex, item_count: job.batch.itemCount, time_zone: job.batch.timeZone, file_sha256: job.sha256, file_size: job.fileSize, ownership: job.belongUserId === job.userId ? 'self' : 'other' } } : {}),
        recording_kind: job.recordingKind,
        ...(recordingDevice ? { recording_device: recordingDevice } : {}),
        ...(job.strategy === undefined ? {} : { strategy: job.strategy }),
        operate_at: job.createdAtMillis,
        orig_name: job.fileName,
        tz_offset: timezoneOffsetMillis,
        start_at: job.startAtMillis,
      },
      session,
      signal,
    )
    const sessionId = stringValue(data.session_id).trim()
    if (sessionId !== '') {
      await this.ensureSessionOwnership(job, {
        sessionId,
        finished: false,
        belongUserId: job.userId,
      }, session, signal)
    }
    return sessionId
  }

  async createChild(job: RecordingImportJob, signal?: AbortSignal): Promise<string> {
    if (job.sessionId === undefined) throw new ArkmePluginError('recording-import-session-missing', '录音导入缺少 Audio 会话', true)
    const data = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/new-child',
      {
        session_id: job.sessionId,
        start_at: 0,
        duration: job.durationMillis,
        file_name: remoteFileName(job),
        expected_size: job.fileSize,
      },
      await this.requireJobSession(job),
      signal,
    )
    this.assertOwnerAccepted(data, 'recording-import-create-child-rejected', 'Audio 子任务创建失败')
    return stringValue(data.child_id).trim()
  }

  async upload(
    job: RecordingImportJob,
    onProgress: (uploadedBytes: number, checkpoint?: Record<string, unknown>) => Promise<void>,
    signal?: AbortSignal,
  ): Promise<void> {
    if (job.childId === undefined) throw new ArkmePluginError('recording-import-child-missing', '缺少录音上传任务', true)
    const controller = new AbortController()
    const uploadSignal = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal])
    const renew = async () => {
      uploadSignal.throwIfAborted()
      await this.runtime.authenticatedAudioPost('/api/v1/audio/renew-upload', { child_id: job.childId },
        await this.requireJobSession(job), uploadSignal, { lane: 'write', bypassCache: true })
    }
    try { await renew() } catch (error) {
      if (uploadSignal.aborted) throw new RecordingImportContractError('recording-import-cancelled', '录音导入已取消')
      throw error
    }
    if (uploadSignal.aborted) throw new RecordingImportContractError('recording-import-cancelled', '录音导入已取消')
    let renewal: Promise<void> | undefined
    let renewalError: unknown
    const timer = setInterval(() => {
      if (renewal !== undefined) return
      renewal = renew().catch(error => { renewalError = error; controller.abort(error) }).finally(() => { renewal = undefined })
    }, 5 * 60 * 1000)
    timer.unref?.()
    try {
      await this.uploadFile(
        job,
        async (path, body) => await this.authenticatedOwnerPost<Record<string, unknown>>(
          job.userId, path, body, uploadSignal, { lane: 'write', bypassCache: true },
        ),
        onProgress,
        async () => await this.requireJobSession(job),
        uploadSignal,
        this.runtime.fetchImpl,
      )
      if (renewal !== undefined) await renewal
      if (renewalError !== undefined) throw renewalError
    } catch (error) {
      throw renewalError ?? error
    } finally {
      clearInterval(timer)
      controller.abort()
      if (renewal !== undefined) await renewal
    }
  }

  async finishChild(job: RecordingImportJob, signal?: AbortSignal): Promise<void> {
    if (job.childId === undefined) throw new ArkmePluginError('recording-import-child-missing', '录音导入缺少 Audio 子任务', true)
    const data = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/child-upload-finish',
      { child_id: job.childId, upload_at: Date.now() },
      await this.requireJobSession(job),
      signal,
    )
    this.assertOwnerAccepted(data, 'recording-import-finish-child-rejected', 'Audio 子任务完成确认失败')
  }

  async finishSession(job: RecordingImportJob, signal?: AbortSignal): Promise<void> {
    if (job.sessionId === undefined) throw new ArkmePluginError('recording-import-session-missing', '录音导入缺少 Audio 会话', true)
    const data = await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
      '/api/v1/audio/finish-session',
      { session_id: job.sessionId },
      await this.requireJobSession(job),
      signal,
    )
    this.assertOwnerAccepted(data, 'recording-import-finish-session-rejected', 'Audio 会话完成确认失败')
  }

  async deleteSession(job: RecordingImportJob): Promise<void> {
    const recovered = await this.recoverSession(job, undefined, false)
    if (recovered?.finished === true) {
      throw new ArkmePluginError(
        'recording-import-already-accepted',
        'Audio 已接受该录音，请重试任务以刷新状态，不能取消已落库录音',
        true,
        409,
      )
    }
    const sessionId = recovered?.sessionId ?? job.sessionId
    if (sessionId === undefined) return
    try {
      await abortRecordingFileUpload(job, async (path, body) => await this.authenticatedOwnerPost<Record<string, unknown>>(
        job.userId, path, body, undefined, { lane: 'write', bypassCache: true },
      ))
    } catch {
      // Owner deletion must still stop late completion if cloud abort is
      // unavailable. Its pending parts retain the existing lifecycle cleanup.
    }
    await this.runtime.authenticatedAudioPost(
      '/api/v1/audio/del-session',
      { session_id: sessionId },
      await this.requireJobSession(job),
      undefined,
      { lane: 'write', bypassCache: true },
    )
  }

  private async requireJobSession(job: RecordingImportJob): Promise<ArkmeSessionCredentials> {
    return await this.requireViewerSession(job.userId)
  }

  private async requireViewerSession(viewerUserId: number): Promise<ArkmeSessionCredentials> {
    const session = await this.runtime.requireSession()
    if (session.userId !== viewerUserId) {
      throw new ArkmePluginError('recording-import-account-mismatch', '登录账号已变化，已停止录音导入', true, 403)
    }
    return session
  }

  private async authenticatedOwnerPost<T>(
    viewerUserId: number,
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
    options: ArkmeRemoteRequestOptions = {},
  ): Promise<T> {
    return await this.runtime.authenticatedAudioPost<T>(
      path,
      body,
      await this.requireViewerSession(viewerUserId),
      signal,
      options,
    )
  }

  private isAccountMismatch(error: unknown): boolean {
    return error instanceof ArkmePluginError && error.code === 'recording-import-account-mismatch'
  }

  private async recoverSession(
    job: RecordingImportJob,
    signal?: AbortSignal,
    normalizeOwnership = true,
  ): Promise<RecoveredAudioSession | undefined> {
    const session = await this.requireJobSession(job)
    const matchesIdentity = (item: Record<string, unknown>): boolean => numberValue(item.source) === 2
        && numberValue(item.start_at) === job.startAtMillis
        && stringValue(item.orig_name) === job.fileName

    if (job.sessionId !== undefined) {
      const recovered = objectValue(await this.runtime.authenticatedAudioPost<Record<string, unknown>>(
        '/api/v1/audio/get-session-by-id',
        { session_id: job.sessionId },
        session,
        signal,
      ))
      if (stringValue(recovered.id).trim() !== job.sessionId || !matchesIdentity(recovered)) {
        throw new RecordingImportContractError(
          'recording-import-session-conflict',
          'Audio 会话检查点与当前任务不一致，已停止操作',
        )
      }
      const result = {
        sessionId: job.sessionId,
        finished: recovered.has_finish_spk === true,
        belongUserId: optionalIntegerValue(recovered.belong_usr),
      }
      if (normalizeOwnership) await this.ensureSessionOwnership(job, result, session, signal)
      return result
    }

    const data = await this.runtime.authenticatedAudioPost<unknown>(
      '/api/v1/audio/get-session-ls',
      {
        to_stamp: job.startAtMillis + 1,
        limit: AUDIO_SESSION_RECOVERY_LIMIT,
        offset: 0,
        query_new: false,
      },
      session,
      signal,
    )
    const rawSessions = objectValue(data).session_ls
    if (!Array.isArray(rawSessions) || rawSessions.length > AUDIO_SESSION_RECOVERY_LIMIT) {
      throw new RecordingImportContractError(
        'recording-import-session-recovery-invalid', 'Audio 会话恢复列表无效，请稍后重试', true,
      )
    }
    const candidates = rawSessions.map(objectValue)
    if (candidates.some(item => stringValue(item.id).trim() === ''
      || optionalIntegerValue(item.start_at) === undefined || numberValue(item.start_at) < 0
      || numberValue(item.start_at) > job.startAtMillis)) {
      throw new RecordingImportContractError(
        'recording-import-session-recovery-invalid', 'Audio 会话恢复列表无效，请稍后重试', true,
      )
    }
    const reachedOlderSession = candidates.some(item => numberValue(item.start_at) < job.startAtMillis)
    if (candidates.length >= AUDIO_SESSION_RECOVERY_LIMIT && !reachedOlderSession) {
      throw new RecordingImportContractError(
        'recording-import-session-recovery-incomplete',
        'Audio 会话恢复范围过大，请稍后重试',
        true,
      )
    }
    const matches = candidates.filter(item => stringValue(item.id).trim() !== ''
      && numberValue(item.operate_at) === job.createdAtMillis
      && matchesIdentity(item))
    if (matches.length > 1) {
      throw new RecordingImportContractError(
        'recording-import-session-ambiguous',
        '检测到多个相同录音会话，已停止自动恢复',
      )
    }
    const recovered = matches[0]
    if (recovered === undefined) return undefined
    const result = {
      sessionId: stringValue(recovered.id).trim(),
      finished: recovered.has_finish_spk === true,
      belongUserId: optionalIntegerValue(recovered.belong_usr),
    }
    if (normalizeOwnership) await this.ensureSessionOwnership(job, result, session, signal)
    return result
  }

  private async ensureSessionOwnership(
    job: RecordingImportJob,
    recovered: RecoveredAudioSession,
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<void> {
    if (recovered.belongUserId === job.belongUserId) return
    if (job.belongUserId !== 0 || recovered.belongUserId !== job.userId) {
      throw new RecordingImportContractError(
        'recording-import-session-ownership-conflict',
        'Audio 会话归属与当前任务不一致，已停止操作',
      )
    }
    await this.runtime.authenticatedAudioPost(
      '/api/v1/audio/modify-session-belong-usr',
      { session_id: recovered.sessionId, belong_usr: 0 },
      session,
      signal,
    )
  }

  private assertOwnerAccepted(
    raw: Record<string, unknown>,
    code: string,
    message: string,
  ): void {
    const data = objectValue(raw)
    if (numberValue(data.err_flag) === 0) return
    throw new ArkmePluginError(code, message, false, 409)
  }
}
