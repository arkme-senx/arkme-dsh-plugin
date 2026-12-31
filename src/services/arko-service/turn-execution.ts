import { randomUUID } from 'node:crypto'
import { arkoImageInputError, ARKO_IMAGE_MIME_TYPES } from '../../arko-image-contract.js'
import { normalizeProductGuideQueryPayload, type ArkmeProductGuideQuery } from '../../arko-product-guide-contract.js'
import {
  ARKO_INPUT_FILE_MAX_BYTES,
  isAllowedArkoInputFileMime,
  isValidArkoExecutionMode,
  isValidArkoPendingTurn,
  isValidArkoThinkingMode,
  type ArkmeArkoPendingTurn,
  type ArkmeArkoStoredTurn,
} from '../../arko-turn-contract.js'
import type { ArkmeLocalFile } from '../../file-transfer-contract.js'
import type { ArkmeSessionCredentials } from '../../keychain-store.js'
import type {
  ArkmeArkoAskResult,
  ArkmeArkoCancelResult,
  ArkmeArkoExecutionMode,
  ArkmeArkoLocalEngineState,
  ArkmeArkoRunStatus,
  ArkmeArkoThinkingMode,
  ArkmeUploadedAsset,
} from '../../types.js'
import { ArkmePluginError, stringValue } from '../service.js'
import { arkoEnsureDelegatedSession } from './conversations-and-history.js'
import {
  ARKO_RUN_STATUSES,
  ARKO_TURN_DEFINITIVE_REJECTION_CODES,
  booleanValue,
  isValidArkoModelRoute,
  numberValue,
  optionalRecord,
  sanitizeDesktopCompanionScreenContext,
  type ArkoServiceHost,
} from './shared.js'

export interface ArkoAskOptions {
  sessionId?: number
  clientTurnUid?: string
  waitMillis?: number
  modelRouteKey?: string
  thinkingMode?: ArkmeArkoThinkingMode
  executionMode?: ArkmeArkoExecutionMode
  selfRuntimeRef?: string
  localEngineState?: ArkmeArkoLocalEngineState
  executionModesSupported?: boolean
  replyToRunUid?: string
  replyToAssistantMsgId?: number
  imageFileRefs?: readonly string[]
  inputFileRef?: string
  expectedUserId?: number
  delegated?: {
    scope?: string
    name?: string
  }
  delegatedCreationSource?: import('../../creation-context.js').DelegatedCreationSource
  companionScreenContext?: Record<string, unknown>
  signal?: AbortSignal
}

function newPendingTurn(
  userId: number,
  sessionId: number,
  clientTurnUid: string,
  text: string,
  images: ArkmeLocalFile[],
  modelRouteKey: string,
  replyToRunUid: string,
  replyToAssistantMsgId?: number,
  inputFile?: ArkmeLocalFile,
): ArkmeArkoPendingTurn {
  return {
    userId,
    sessionId,
    clientTurnUid,
    text,
    ...(images.length ? { images } : {}),
    ...(inputFile ? { inputFile } : {}),
    createdAtMillis: Date.now(),
    localUserMessageId: randomUUID(),
    localAssistantMessageId: randomUUID(),
    ...(replyToRunUid ? { replyToRunUid, replyToAssistantMsgId: replyToAssistantMsgId! } : modelRouteKey ? { modelRouteKey } : {}),
  }
}

function mapArkoRecoveryStateError(error: unknown): never {
  if (error instanceof ArkmePluginError) throw error
  const message = error instanceof Error ? error.message : ''
  if (message === 'Arko 发送恢复数据损坏') {
    throw new ArkmePluginError(
      'arko-recovery-corrupted',
      'Arko 发送恢复数据异常，原记录已保留，请先检查或放弃待发送消息后重试',
      false,
      409,
      { cause: error },
    )
  }
  if (message === 'Arko 待确认消息过多，请先处理原消息') {
    throw new ArkmePluginError(
      'arko-pending-limit',
      'Arko 待确认消息过多，请先确认或放弃原消息后再发送',
      false,
      409,
      { cause: error },
    )
  }
  if (message === 'Arko 轮次标识已用于其他内容' || message === 'Arko 请求已冻结，不能修改') {
    throw new ArkmePluginError('arko-turn-conflict', '本轮发送内容已冻结，请确认原请求结果', false, 409, { cause: error })
  }
  if (message === 'Arko 发送恢复参数无效' || message === 'Arko 请求恢复数据无效' || message === 'Arko 账号无效') {
    throw new ArkmePluginError('arko-turn-invalid', 'Arko 待确认消息无效', false, 400, { cause: error })
  }
  throw error
}

async function runArkoRecoveryStateOp<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    mapArkoRecoveryStateError(error)
  }
}

export async function arkoAsk(
  host: ArkoServiceHost,
  text: string,
  options: ArkoAskOptions = {},
): Promise<ArkmeArkoAskResult> {
  const session = await host.runtime.requireSession()
  if (options.expectedUserId !== undefined && options.expectedUserId !== session.userId) {
    throw new ArkmePluginError('arko-account-changed', '账号已切换，本次发送已取消', false)
  }
  const clientTurnUid = options.clientTurnUid?.trim() || randomUUID()
  const previous = await runArkoRecoveryStateOp(() => host.runtime.stateStore.arkoTurn(session.userId, clientTurnUid))
  if (previous !== undefined) {
    const turn = previous.turn
    if (turn.text !== text || (options.sessionId !== undefined && turn.sessionId !== options.sessionId)
      || JSON.stringify(turn.images?.map(file => file.fileRef) ?? []) !== JSON.stringify(options.imageFileRefs ?? [])
      || (turn.inputFile?.fileRef ?? '') !== (options.inputFileRef?.trim() ?? '')
      || turn.replyToRunUid !== (options.replyToRunUid?.trim() || undefined)
      || turn.replyToAssistantMsgId !== options.replyToAssistantMsgId
      || (options.modelRouteKey !== undefined && turn.modelRouteKey !== options.modelRouteKey)) {
      throw new ArkmePluginError('arko-turn-conflict', '本轮发送内容已冻结，请确认原请求结果', false)
    }
    if (previous.request !== undefined) return postArkoTurn(host, session, previous, options.waitMillis, options.signal)
  }
  const sessionId = previous?.turn.sessionId
    ?? options.sessionId
    ?? (options.delegated !== undefined
      ? await arkoEnsureDelegatedSession(host, session, options.delegated.scope, options.delegated.name, options.signal)
      : (await host.arkoEnsureSession(options.signal)).sessionId)
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const replyToRunUid = options.replyToRunUid?.trim() ?? ''
  const replyToAssistantMsgId = options.replyToAssistantMsgId
  const hasContinuationRun = replyToRunUid !== ''
  const hasContinuationMessage = replyToAssistantMsgId !== undefined
    && Number.isSafeInteger(replyToAssistantMsgId) && replyToAssistantMsgId > 0
  if (hasContinuationRun !== hasContinuationMessage) {
    throw new ArkmePluginError('arko-continuation-invalid', 'Arko 续接参数不完整', false)
  }
  const modelRouteKey = previous?.turn.modelRouteKey ?? options.modelRouteKey?.trim() ?? ''
  if (hasContinuationRun && modelRouteKey !== '') {
    throw new ArkmePluginError('arko-continuation-model-invalid', '继续 Arko 任务时不能切换模型', false)
  }
  if (modelRouteKey !== '' && !isValidArkoModelRoute(modelRouteKey)) {
    throw new ArkmePluginError('arko-model-route-invalid', '请选择有效的 Arko 模型', false)
  }
  const imageFileRefs = options.imageFileRefs ?? []
  const inputFileRef = options.inputFileRef?.trim() ?? ''
  if (imageFileRefs.length > 0 && inputFileRef !== '') {
    throw new ArkmePluginError('arko-attachment-conflict', '单条消息不能同时附加图片组和文件，请分开发送', false, 400)
  }
  let attachments: ArkmeUploadedAsset[] = []
  let files: ArkmeLocalFile[] = previous?.turn.images ?? []
  let inputFile: ArkmeLocalFile | undefined = previous?.turn.inputFile
  let uploadedInputFile: ArkmeUploadedAsset | undefined
  if (imageFileRefs.length > 0) {
    if (hasContinuationRun && !(await host.arkoRunStatus(sessionId, replyToRunUid, options.signal)).imageInputSupported) {
      throw new ArkmePluginError('arko-image-continuation-unavailable', '当前任务使用的模型不支持图片，图片已保留', false)
    }
    if (imageFileRefs.length > 9 || new Set(imageFileRefs).size !== imageFileRefs.length
      || imageFileRefs.some(ref => !/^arkme-file-v1\.[0-9a-f-]{36}$/.test(ref))) {
      throw new ArkmePluginError('arko-image-invalid', '请选择有效的图片附件', false)
    }
    const catalog = hasContinuationRun ? undefined : await host.arkoModelCatalog(options.signal)
    const capability = catalog === undefined
      ? { protocolVersion: 1 as const, maxImages: 9, maxImageBytes: 20 * 1024 * 1024, maxTotalBytes: 180 * 1024 * 1024, mimeTypes: [...ARKO_IMAGE_MIME_TYPES] }
      : catalog.options.find(option => option.routeKey === (modelRouteKey || catalog.effectiveRouteKey))?.imageInput
    if (capability === undefined || host.images === undefined) {
      throw new ArkmePluginError('arko-images-unavailable', arkoImageInputError(undefined, [{ mimeType: '', size: 0, fileName: '' }])!, false)
    }
    files = await Promise.all(imageFileRefs.map(async ref => (await host.images!.read(ref)).file))
    const invalid = arkoImageInputError(capability, files)
    if (invalid !== undefined) throw new ArkmePluginError('arko-image-invalid', invalid, false)
    const turn = previous?.turn ?? newPendingTurn(session.userId, sessionId, clientTurnUid, text, files, modelRouteKey, replyToRunUid, replyToAssistantMsgId)
    if (host.images.withReferences === undefined) {
      throw new ArkmePluginError('arko-recovery-unavailable', '当前插件缺少可靠图片恢复能力，请更新插件', false)
    }
    await runArkoRecoveryStateOp(() => host.images!.withReferences!(imageFileRefs, session.userId, () => host.runtime.stateStore.prepareArkoTurn(session.userId, turn)))
    attachments = await host.images.upload(imageFileRefs, options.signal)
    if (attachments.length !== imageFileRefs.length) {
      throw new ArkmePluginError('arko-image-upload-incomplete', '图片上传未完成，请重试', true)
    }
    if ((await host.runtime.requireSession()).userId !== session.userId) {
      throw new ArkmePluginError('arko-account-changed', '账号已切换，本次发送已取消', false)
    }
  } else if (inputFileRef !== '') {
    if (!/^arkme-file-v1\.[0-9a-f-]{36}$/.test(inputFileRef)) {
      throw new ArkmePluginError('arko-file-invalid', '请选择有效的文件附件', false, 400)
    }
    if (host.images === undefined) {
      throw new ArkmePluginError('arko-files-unavailable', '当前环境暂不支持文件附件上传', false)
    }
    inputFile = (await host.images.read(inputFileRef)).file
    if (!isAllowedArkoInputFileMime(inputFile.mimeType)) {
      throw new ArkmePluginError('arko-file-invalid', '暂不支持该文件类型（支持 PDF/Word/Excel/PPT/TXT/MD/CSV/JSON/ZIP/音视频）', false, 400)
    }
    if (inputFile.size <= 0 || inputFile.size > ARKO_INPUT_FILE_MAX_BYTES) {
      throw new ArkmePluginError('arko-file-invalid', '文件为空或超过 100 MiB 限制', false, 400)
    }
    const turn = previous?.turn ?? newPendingTurn(session.userId, sessionId, clientTurnUid, text, [], modelRouteKey, replyToRunUid, replyToAssistantMsgId, inputFile)
    if (host.images.withReferences === undefined) {
      throw new ArkmePluginError('arko-recovery-unavailable', '当前插件缺少可靠文件恢复能力，请更新插件', false)
    }
    await runArkoRecoveryStateOp(() => host.images!.withReferences!([inputFileRef], session.userId, () => host.runtime.stateStore.prepareArkoTurn(session.userId, turn)))
    const uploadedList = await host.images.upload([inputFileRef], options.signal)
    uploadedInputFile = uploadedList[0]
    if (!uploadedInputFile?.fileAssetUid) {
      throw new ArkmePluginError('arko-file-upload-incomplete', '文件上传未完成，请重试', true)
    }
    if ((await host.runtime.requireSession()).userId !== session.userId) {
      throw new ArkmePluginError('arko-account-changed', '账号已切换，本次发送已取消', false)
    }
  }
  const delegatedScope = options.delegated?.scope?.trim()
  const extra = options.delegated === undefined
    ? '{}'
    : JSON.stringify({
        source: 'dsh_agent',
        ...(delegatedScope ? { dsh_session_id: delegatedScope } : {}),
      })
  const clientContext = host.desktopClientContext(
    options.executionModesSupported === true
      ? {
          selfRuntimeRef: options.selfRuntimeRef,
          localEngineState: options.localEngineState,
        }
      : undefined,
  )
  const sanitizedScreenContext = sanitizeDesktopCompanionScreenContext(options.companionScreenContext)
  const thinkingMode = options.thinkingMode !== undefined && isValidArkoThinkingMode(options.thinkingMode)
    ? options.thinkingMode
    : undefined
  const executionMode = options.executionModesSupported === true
    && options.executionMode !== undefined
    && isValidArkoExecutionMode(options.executionMode)
    ? options.executionMode
    : undefined
  const body: Record<string, unknown> = {
    model: 2,
    session_id: sessionId,
    content: text,
    extra,
    ...(timezone === undefined || timezone.trim() === '' ? {} : { tz_inna: timezone.trim() }),
    client_turn_uid: clientTurnUid,
    ...(hasContinuationRun ? {
      reply_to_run_uid: replyToRunUid,
      reply_to_assistant_msg_id: replyToAssistantMsgId,
    } : {}),
    client_capabilities: [
      'dsh.arko.v1',
      ...(options.delegated === undefined ? ['screen_screenshot_share.v1', 'call_start.v1'] : []),
      ...(attachments.length ? ['dsh.arko.images.v1'] : []),
      ...(uploadedInputFile ? ['dsh.arko.input-attachment.v1'] : []),
    ],
    ...(clientContext === undefined ? {} : { client_context: clientContext }),
    ...(thinkingMode === undefined ? {} : { thinking_mode: thinkingMode }),
    ...(executionMode === undefined ? {} : { execution_mode: executionMode }),
    ...(sanitizedScreenContext === undefined ? {} : { companion_screen_context: sanitizedScreenContext }),
    ...(options.delegatedCreationSource === undefined ? {} : { delegated_creation_source: options.delegatedCreationSource }),
    ...(attachments.length === 0 ? {} : {
      attachments_protocol_version: 1,
      attachments: attachments.map(asset => ({
        type: 'image',
        file_asset_uid: asset.fileAssetUid,
        file_name: asset.fileName,
        mime_type: asset.mimeType,
        size: asset.size,
      })),
    }),
    ...(uploadedInputFile === undefined ? {} : {
      input_attachment: {
        type: 'file',
        file_asset_uid: uploadedInputFile.fileAssetUid,
      },
    }),
  }
  if (modelRouteKey !== '') body.model_route_key = modelRouteKey
  const turn = previous?.turn ?? newPendingTurn(session.userId, sessionId, clientTurnUid, text, files, modelRouteKey, replyToRunUid, replyToAssistantMsgId, inputFile)
  await runArkoRecoveryStateOp(() => host.runtime.stateStore.prepareArkoTurn(session.userId, turn, body))
  return postArkoTurn(host, session, { turn, request: body }, options.waitMillis, options.signal)
}

export async function arkoPendingTurns(host: ArkoServiceHost, expectedUserId?: number): Promise<ArkmeArkoPendingTurn[]> {
  const session = await host.runtime.requireSession()
  if (expectedUserId !== undefined && session.userId !== expectedUserId) {
    throw new ArkmePluginError('arko-account-changed', '账号已切换', false)
  }
  return await runArkoRecoveryStateOp(() => host.runtime.stateStore.arkoPendingTurns(session.userId))
}

export async function arkoPrepareTurn(host: ArkoServiceHost, turn: ArkmeArkoPendingTurn): Promise<void> {
  const session = await host.runtime.requireSession()
  if (!isValidArkoPendingTurn(turn, session.userId)) {
    throw new ArkmePluginError('arko-turn-invalid', 'Arko 待确认消息无效', false)
  }
  const refs = [...(turn.images?.map(file => file.fileRef) ?? []), ...(turn.inputFile ? [turn.inputFile.fileRef] : [])]
  if (refs.length) {
    if (!host.images?.withReferences) throw new ArkmePluginError('arko-recovery-unavailable', '可靠附件恢复能力不可用', false)
    await runArkoRecoveryStateOp(() => host.images!.withReferences!(refs, session.userId, () => host.runtime.stateStore.prepareArkoTurn(session.userId, turn)))
  } else {
    await runArkoRecoveryStateOp(() => host.runtime.stateStore.prepareArkoTurn(session.userId, turn))
  }
}

export async function arkoAcknowledgeTurn(host: ArkoServiceHost, uid: string, expectedUserId?: number): Promise<void> {
  const session = await host.runtime.requireSession()
  if (expectedUserId !== undefined && session.userId !== expectedUserId) {
    throw new ArkmePluginError('arko-account-changed', '账号已切换', false)
  }
  await runArkoRecoveryStateOp(() => host.runtime.stateStore.acknowledgeArkoTurn(session.userId, uid))
}

async function postArkoTurn(
  host: ArkoServiceHost,
  session: ArkmeSessionCredentials,
  stored: ArkmeArkoStoredTurn,
  waitMillis?: number,
  signal?: AbortSignal,
): Promise<ArkmeArkoAskResult> {
  const rawBody = stored.request!
  const sessionId = stored.turn.sessionId
  const existingCaps = Array.isArray(rawBody.client_capabilities)
    ? rawBody.client_capabilities.filter((v): v is string => typeof v === 'string')
    : []
  const clientCapabilities = existingCaps.includes('appearance_theme.v1')
    ? existingCaps
    : [...existingCaps, 'appearance_theme.v1']
  const body: Record<string, unknown> = { ...rawBody, client_capabilities: clientCapabilities }
  if ((await host.runtime.requireSession()).userId !== stored.turn.userId) {
    throw new ArkmePluginError('arko-account-changed', '账号已切换，本次发送已取消', false)
  }
  const accepted = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    body.input_attachment !== undefined
      ? '/api/v1/qa/new-msg-v4'
      : Array.isArray(body.attachments) && body.attachments.length
        ? '/api/v1/qa/new-msg-v3'
        : '/api/v1/qa/new-msg-v2',
    body,
    session,
    signal,
  ).catch(async error => {
    if (!(error instanceof ArkmePluginError)
      || !ARKO_TURN_DEFINITIVE_REJECTION_CODES.has(error.code)) throw error
    await host.runtime.stateStore.acknowledgeArkoTurn(stored.turn.userId, stored.turn.clientTurnUid).catch(() => undefined)
    if (error.code === 'arkme-code-1108') {
      throw new ArkmePluginError('arko-history-changed', '对话历史已更改，本次未发送；请刷新后重新发送', false, 409)
    }
    throw new ArkmePluginError(error.code, error.message, false)
  })
  const userMsgId = numberValue(accepted.user_msg_id)
  const assistantMsgId = numberValue(accepted.assistant_msg_id)
  const acceptedSessionId = numberValue(accepted.session_id) || sessionId
  if (!Number.isSafeInteger(acceptedSessionId) || acceptedSessionId <= 0
    || !Number.isSafeInteger(userMsgId) || userMsgId <= 0
    || !Number.isSafeInteger(assistantMsgId) || assistantMsgId <= 0) {
    throw new ArkmePluginError('arko-ask-contract-invalid', 'Arko 消息响应不完整', true, 502)
  }
  const runUid = stringValue(accepted.run_uid).trim()
  if (runUid === '') {
    throw new ArkmePluginError('arko-ask-contract-invalid', 'Arko 消息响应缺少运行标识', true, 502)
  }
  try {
    await host.runtime.stateStore.acknowledgeArkoTurn(stored.turn.userId, stored.turn.clientTurnUid)
  } catch { /* Recover the accepted turn through its original identity. */ }
  let events: { events: string[]; timedOut: boolean }
  try {
    events = await host.authenticatedIntelligentSseEvents(
      '/api/v1/qa/stream-v2',
      { session_id: acceptedSessionId, user_msg_id: userMsgId, assistant_msg_id: assistantMsgId },
      waitMillis ?? 25_000,
      session,
      signal,
    )
  } catch (error) {
    if (error instanceof ArkmePluginError && error.code === 'arko-stream-cancelled') throw error
    events = { events: [], timedOut: true }
  }
  const projected = host.projectArkoStreamEvents({
    sessionId: acceptedSessionId,
    userMsgId,
    assistantMsgId,
    runUid,
    initialStatus: 'queued',
    events: events.events,
    timedOut: events.timedOut,
    userId: session.userId,
  })
  if (projected.run?.clientAction) {
    const mappedAction = await host.projectClientAction(projected.run.clientAction, session.userId)
    if (mappedAction) {
      return { ...projected, run: { ...projected.run, clientAction: mappedAction } }
    }
  }
  return projected
}

export async function arkoProductGuide(
  host: ArkoServiceHost,
  query: ArkmeProductGuideQuery = {},
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const session = await host.runtime.requireSession()
  const payload = normalizeProductGuideQueryPayload(query, host.desktopClientContext())
  const data = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/agent/product-guide/query',
    payload,
    session,
    signal,
    { lane: 'interactive-read', bypassCache: true, cacheMs: 0 },
  )
  if (!data || typeof data !== 'object' || data.ok !== true) {
    throw new ArkmePluginError('arko-product-guide-invalid', '产品指南查询响应无效', true, 502)
  }
  return data
}

export async function arkoRunStatus(
  host: ArkoServiceHost,
  sessionId: number,
  runUid: string,
  signal?: AbortSignal,
): Promise<ArkmeArkoRunStatus> {
  const session = await host.runtime.requireSession()
  const data = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/agent/runs/status',
    { session_id: sessionId, run_uid: runUid.trim() },
    session,
    signal,
  )
  const status = stringValue(data.status).trim()
  const normalizedRunUid = stringValue(data.run_uid).trim() || runUid.trim()
  const sequence = numberValue(data.sequence)
  const surfaceAssistantMsgId = numberValue(data.surface_assistant_msg_id)
  const rawClientAction = optionalRecord(data.client_action)
  const clientAction = await host.projectClientAction(rawClientAction, session.userId)
  if (normalizedRunUid !== runUid.trim() || !ARKO_RUN_STATUSES.has(status)
    || !Number.isSafeInteger(sequence) || sequence < 0
    || !Number.isSafeInteger(surfaceAssistantMsgId) || surfaceAssistantMsgId <= 0) {
    throw new ArkmePluginError('arko-run-status-contract-invalid', 'Arko 运行状态响应不完整', true, 502)
  }
  return {
    sessionId,
    runUid: normalizedRunUid,
    status,
    sequence,
    surfaceAssistantMsgId,
    retryable: booleanValue(data.retryable),
    imageInputSupported: booleanValue(data.image_input_supported),
    ...(stringValue(data.error_code).trim() === '' ? {} : { errorCode: stringValue(data.error_code).trim() }),
    ...(stringValue(data.retry_of_run_uid).trim() === '' ? {} : { retryOfRunUid: stringValue(data.retry_of_run_uid).trim() }),
    ...(clientAction === undefined ? {} : { clientAction }),
  }
}

export async function arkoCancel(
  host: ArkoServiceHost,
  sessionId: number,
  assistantMsgId: number,
  runUid: string,
  signal?: AbortSignal,
): Promise<ArkmeArkoCancelResult> {
  const session = await host.runtime.requireSession()
  const data = await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/agent/runs/cancel',
    { session_id: sessionId, assistant_msg_id: assistantMsgId, run_uid: runUid.trim() },
    session,
    signal,
  )
  const status = stringValue(data.status).trim()
  const normalizedRunUid = stringValue(data.run_uid).trim() || runUid.trim()
  if (normalizedRunUid === '' || status === '') {
    throw new ArkmePluginError('arko-cancel-contract-invalid', 'Arko 取消响应不完整', true, 502)
  }
  return { sessionId, assistantMsgId, runUid: normalizedRunUid, status }
}

export async function arkoCompanionEligibility(
  host: ArkoServiceHost,
  domain: 'desktop' | 'web' = 'desktop',
  signal?: AbortSignal,
): Promise<{ eligible: boolean; killSwitch: boolean }> {
  const normalized = domain === 'web' ? 'web' : 'desktop'
  try {
    const session = await host.runtime.requireSession()
    const data = await host.runtime.authenticatedIntelligentGet<Record<string, unknown>>(
      `/api/v1/companion/live/eligibility?domain=${normalized}`,
      session,
      signal,
      { lane: 'interactive-read', cacheMs: 30_000 },
    )
    const killSwitch = booleanValue(data.kill_switch)
    const eligible = data.eligible !== false && !killSwitch
    return { eligible, killSwitch }
  } catch (error) {
    if (
      error instanceof ArkmePluginError &&
      (['auth-http-401', 'auth-http-403', 'arkme-code-1004'].includes(error.code) ||
        error.httpStatus === 403 ||
        error.httpStatus === 404 ||
        error.upstreamStatus === 403 ||
        error.upstreamStatus === 404)
    ) {
      return { eligible: false, killSwitch: false }
    }
    return { eligible: true, killSwitch: false }
  }
}

export async function arkoSubmitClientAction(
  host: ArkoServiceHost,
  input: {
    sessionId: number
    assistantMsgId: number
    runUid: string
    actionUid: string
    resultUid?: string
    toolCallId: string
    toolName: string
    clientActionKind: string
    clientResult: Record<string, unknown>
  },
  signal?: AbortSignal,
): Promise<{ ok: true }> {
  const session = await host.runtime.requireSession()
  await host.runtime.authenticatedIntelligentPost<Record<string, unknown>>(
    '/api/v1/agent/runs/client-action/result',
    {
      session_id: input.sessionId,
      assistant_msg_id: input.assistantMsgId,
      run_uid: input.runUid.trim(),
      action_uid: input.actionUid.trim(),
      result_uid: (input.resultUid?.trim() || randomUUID()),
      tool_call_id: input.toolCallId.trim(),
      tool_name: input.toolName.trim(),
      client_action_kind: input.clientActionKind.trim(),
      client_result: input.clientResult,
    },
    session,
    signal,
  )
  return { ok: true }
}
