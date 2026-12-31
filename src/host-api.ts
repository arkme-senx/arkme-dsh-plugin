// PARITY_SPEC: docs/feature-parity/host-error-and-arko-model-catalog.md (跨端对齐必读：Host 边界异常归一化、脱敏日志、Arko 模型目录 1024 护栏与来源作用域错误横幅)
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AppMigrationManager } from './app-migration.js'
import { ArkmePluginError, ArkmeService } from './arkme-service.js'
import { DayReviewConfirmation } from './calendar-day-review-confirmation.js'
import { historyReadTrace, measureConversationRead } from './conversation-read-diagnostics.js'
import type { DshAccountSessions } from './dsh-remote/account-sessions.js'
import { DSH_DIRECTORY_DELTA_MAX_BYTES, parseDshDirectoryDelta, type DshDirectoryDelta } from './dsh-remote/account-session-directory.js'
import { DshRemoteError } from './dsh-remote/errors.js'
import type { DshRemoteHostFacade } from './dsh-remote/types.js'
import type { ArkmeCloudMarketClient } from './extensions/cloud-market-client.js'
import type { ArkmeDesktopExtensionQuarantine } from './extensions/desktop-quarantine.js'
import type { ArkmeExtensionInstallTasks } from './extensions/install-tasks.js'
import type { ArkmeExtensionManager } from './extensions/manager.js'
import type { ArkmeOwnedExtensionInventory } from './extensions/owned-inventory.js'
import { directoryTraceHeader, directoryTraceSignals, groupInteractionTrace, groupInteractionTraceEnabled, isDirectoryTraceId } from './group-interaction-diagnostics.js'
import { HOST_ROUTE_TABLE } from './host-routes/index.js'
import {
  MAX_MESSAGE_ACTION_REF_CHARS,
  MAX_MESSAGE_REPORT_REF_CHARS,
  MAX_MESSAGE_WITHDRAWAL_REF_CHARS,
  recordExportOptions,
  stringParam,
  type ArkmeExtensionRuntimeInvoker,
} from './host-routes/types.js'
import type { LocalCaseOwner } from './local-case/owner.js'
import type { LocalRecorderOwner } from './local-recorder/owner.js'
import { callLocalRecorder } from './local-recorder/routes.js'
import type { ArkmeDesktopMiniAppRuntime } from './miniapps/desktop-runtime.js'
import type { ManagedOpenApiMcpController } from './openapi-mcp/controller.js'
import { ArkmeOutgoingCallError } from './outgoing-call-contract.js'
import { parseDayReviewQuery } from './calendar-day-review.js'
import { ArkmePluginUpdateError, ArkmePluginUpdateManager } from './plugin-update.js'
import { readPriorityHeader, supportsBackgroundRead } from './read-scheduling.js'
import type { RecordAppOperation } from './record-app-contract.js'
import { RECORD_MANIFEST_IMPORT_MAX_HTTP_REQUEST_BYTES } from './record-manifest-import-contract.js'
import { RECORDING_DELETION_CONFIRMATION_QUERY } from './recording-deletion-contract.js'
import { RecordingImportContractError } from './recording-import-contract.js'
import { ArkmeDirectMessageAdmissionError } from './services/direct-message-admission-service.js'
import { extractSafeErrorDiagnostic, normalizeHostCoordinatorError } from './services/service-error.js'
import type { TeamServicePort } from './services/team-service.js'
import type { TeamAppOperation } from './team-app-contract.js'
import { ARKME_WORLD_PUBLISH_MAX_IMAGE_BYTES, type ArkmePluginRequest, type ArkmePluginResponse } from './types.js'
import { isOriginTrusted } from './web-cookie-session-store.js'

export type { ArkmeExtensionRuntimeInvoker }

const HOST_DIAGNOSTIC_SPECIAL_OPERATIONS = new Set([
  'recording.deletion.confirmation',
  'calendar.day-review.confirmation',
  'remote.session.observe',
  'remote.sessions.observe',
  'arko.export',
  'data.export',
])

const HOST_DIAGNOSTIC_LOCAL_RECORDER_OPERATIONS = new Set([
  'recorders.local.snapshot',
  'recorders.local.discover',
  'recorders.local.sync',
  'recorders.local.stop',
  'recorders.local.recordings',
  'recorders.local.prepare',
  'recorders.local.import',
  'recorders.local.import-batch',
  'recorders.local.pendant.probe',
  'recorders.local.pendant.sync',
  'recorders.local.pendant.stop',
  'recorders.local.pendant.sync-time',
  'recorders.local.pendant.reclaim',
  'recorders.local.case.refresh',
  'recorders.local.case.upgrade',
  'recorders.local.case.diagnostics',
  'recorders.local.case.wifi.list',
  'recorders.local.case.wifi.scan',
  'recorders.local.case.wifi.set',
  'recorders.local.case.wifi.delete',
  'recorders.local.case.sd.auto-clean',
  'recorders.local.case.sd.clean',
  'recorders.local.case.sd.clean-status',
])

function safeDiagnosticOperationName(operation: string | undefined): string {
  if (!operation) return 'unknown'
  if (HOST_DIAGNOSTIC_SPECIAL_OPERATIONS.has(operation)
    || Object.hasOwn(HOST_ROUTE_TABLE, operation)
    || HOST_DIAGNOSTIC_LOCAL_RECORDER_OPERATIONS.has(operation)) {
    return operation
  }
  if (operation.startsWith('team.app.')) return 'team.app'
  return 'unknown'
}

const MAX_STANDARD_REQUEST_BYTES = 128 * 1024

const MAX_RELATED_QUICK_NOTE_REQUEST_BYTES = MAX_MESSAGE_ACTION_REF_CHARS + (64 * 1024)

const MAX_OWNER_MESSAGE_ACTION_REQUEST_BYTES = 10 * 1024 * 1024

const MAX_NATIVE_REQUEST_BYTES = 64 * 1024 * 1024

export const MAX_HOST_API_REQUEST_BYTES = MAX_NATIVE_REQUEST_BYTES

const MAX_REQUEST_BYTES = MAX_HOST_API_REQUEST_BYTES

function requestBytesLimit(operation: string, params?: unknown): number {
  if (operation === 'records.import-manifest.prepare') return RECORD_MANIFEST_IMPORT_MAX_HTTP_REQUEST_BYTES
  if (operation === 'recordings.transcript.page' || operation === 'recordings.transcript.seek' || operation === 'recordings.day.overview' || operation === 'recordings.day.review' || operation === 'recordings.watch') return MAX_OWNER_MESSAGE_ACTION_REQUEST_BYTES
  if (operation === 'team.world' && params && typeof params === 'object' && (params as Record<string, unknown>).action === 'image-upload') return Math.ceil(ARKME_WORLD_PUBLISH_MAX_IMAGE_BYTES / 3) * 4 + 64 * 1024
  if (operation === 'dictation.transcribe') return 600 * 1024
  if (operation === 'models.hub.media.execute') return 512 * 1024
  if (operation === 'miniapps.desktop.bridge') return 300 * 1024
  if (operation === 'native-chat.local-mark.list' || operation === 'native-chat.local-mark.change' || operation === 'arko.local-mark.list' || operation === 'arko.local-mark.change') return 2 * 1024 * 1024
  // A selection contains up to 100 signed item references, not 100 raw IDs.
  if (['recordings.speaker.correction.apply', 'recordings.speaker.correction.preview', 'recordings.speaker.evidence.query'].includes(operation)) return 1024 * 1024
  if (operation === 'team.profile.avatar.upload' || operation === 'team.app.profile.avatar.upload') return 3*1024*1024
  if (operation === 'remote.session.native') return MAX_NATIVE_REQUEST_BYTES
  if (operation === 'source.related-quick-notes.from-message' || operation === 'source.message-thoughts.query' || operation.startsWith('source.message-thought-continuations.')) return MAX_RELATED_QUICK_NOTE_REQUEST_BYTES
  if (operation === 'message-actions.copy-link' || operation === 'message-actions.forward' || operation === 'native-chat.forward' || operation === 'native-chat.copy-link') {
    return MAX_OWNER_MESSAGE_ACTION_REQUEST_BYTES
  }
  return MAX_STANDARD_REQUEST_BYTES
}

function isLoopback(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

async function readRequest(req: IncomingMessage): Promise<ArkmePluginRequest> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += buffer.length
    if (bytes > MAX_REQUEST_BYTES) {
      throw new ArkmePluginError('request-too-large', '请求内容过大', false, 413)
    }
    chunks.push(buffer)
  }
  let value: unknown
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    throw new ArkmePluginError('request-invalid', '请求 JSON 无效', false, 400, { cause: error })
  }
  if (value === null || typeof value !== 'object') {
    throw new ArkmePluginError('request-invalid', '请求格式无效', false)
  }
  const source = value as Record<string, unknown>
  if (typeof source.operation !== 'string') {
    throw new ArkmePluginError('operation-required', '缺少操作类型', false)
  }
  if (bytes > requestBytesLimit(source.operation, source.params)) {
    throw new ArkmePluginError('request-too-large', '请求内容过大', false, 413)
  }
  return {
    operation: source.operation as ArkmePluginRequest['operation'],
    ...(source.params !== null && typeof source.params === 'object'
      ? { params: source.params as Record<string, unknown> }
      : {}),
  }
}

function writeJson(res: ServerResponse, status: number, body: ArkmePluginResponse, started?: number, phases?: string): void {
  const encodeStarted = phases === undefined ? undefined : performance.now()
  const encoded = JSON.stringify(body)
  if (encodeStarted !== undefined) {
    phases = `${phases ? phases + ', ' : ''}arkme-host-encode;dur=${(performance.now() - encodeStarted).toFixed(1)}`
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(encoded),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    // Standard timing metadata separates Host execution from browser queueing
    // and transport. No request parameters, identity or upstream URL is exposed.
    ...(started === undefined ? {} : { 'Server-Timing': `arkme;dur=${Math.max(0, performance.now() - started).toFixed(1)}${phases ? ', ' + phases : ''}` }),
  })
  res.end(encoded)
}

export interface ArkmeHostApiOptions {
  localRecorder?: LocalRecorderOwner
  localCase?: LocalCaseOwner
  expectedPort: number
  allowNonLoopback: boolean
  allowedOrigins?: readonly string[]
  migrationManager?: AppMigrationManager
  updateManager?: Pick<
    ArkmePluginUpdateManager,
    'status' | 'check' | 'acknowledge' | 'install' | 'installStatus'
  >
  extensionManager?: () => ArkmeExtensionManager | undefined
  cloudMarketClient?: () => ArkmeCloudMarketClient | undefined
  extensionInstallTasks?: () => ArkmeExtensionInstallTasks | undefined
  ownedExtensionInventory?: () => ArkmeOwnedExtensionInventory | undefined
  extensionRuntime?: ArkmeExtensionRuntimeInvoker
  accountSessions?: () => DshAccountSessions | undefined
  remoteHost?: () => DshRemoteHostFacade | undefined
  remoteUnavailableReason?: () => string
  desktopQuarantine?: Pick<ArkmeDesktopExtensionQuarantine, 'status' | 'dismiss' | 'reenable' | 'health'>
  openApiMcpController?: Pick<ManagedOpenApiMcpController, 'status' | 'retry'>
  antigravityRemoteController?: Pick<
    import('./antigravity-remote-dispatch.js').AntigravityRemoteDispatchController,
    'status' | 'enable' | 'disable' | 'testDispatch'
  >
  teamService?: TeamServicePort
  miniAppDesktopRuntime?: ArkmeDesktopMiniAppRuntime | (() => ArkmeDesktopMiniAppRuntime | undefined)
  openDocsExternalUrl?: (url: string) => void | Promise<void>
}

const EXPLICIT_ORIGIN_REQUIRED_OPERATIONS = new Set([
  'plugin.update.install',
  'plugin.update.acknowledge',
  'plugin.update.check',
  'bots.manage.reveal-token',
  'bots.manage.delete',
  'bots.manage.update',
  'auth.logout',
  'auth.cancellation.submit',
  'device.lock.setup',
  'device.lock.change-passcode',
  'device.lock.disable',
  'link.metadata',
  'share.preview',
  'docs.open',
  'docs.link.preview',
  'docs.notifications.summary',
  'docs.notifications.list',
  'docs.notifications.mark-read',
  'user-ban.ban',
  'user-ban.unban',
  'offline-context',
  'remote.reportCurrentSession',
  'source.message-preparing.report',
  'source.message-preparing.cancel',
  'data.export',
  'data.export.saved',
  'data.export.directory.pick',
  'data.export.directory.open',
  'arko.ask',
  'arko.pending.prepare',
  'arko.pending.acknowledge',
  'arko.task.session',
  'calendar.day-recap',
  'calendar.day-review.create',
  'calendar.day-review.resume',
  'calendar.day-review.reconcile',
  'calendar.day-review.confirmation',
  'recordings.speech-statistics.create',
  'chat.word-frequency.create',
  'beans.topup.create',
  'beans.aiPoints.purchase',
  'arrangements.conversation.recognition.set',
  'arrangements.occurrences.reviews.decide',
  'arrangements.occurrences.history.preview',
  'arrangements.occurrences.history.apply',
  'arrangements.recognition.settings.set',
  'arrangements.recognition.preview',
  'arrangements.recognition.apply',
  'recordings.voice-triggers.rules.set',
  'recordings.voice-triggers.decide',
  'recordings.import.file',
  'recordings.strategies.start',
  'recordings.strategies.preference.set',
  'explore.mutate',
  'explore.settings.save',
  'source.record-delete',
  'user.arkme-id.set',
  'extensions.delete',
  'extensions.reviews.create',
  'extensions.audit.check',
  'extensions.install.start',
  'extensions.install.pause',
  'extensions.install.resume',
  'extensions.enabled.set',
  'extensions.metadata.update',
  'extensions.share.rotate',
  'extensions.preview.delete',
  'extensions.preview.reorder',
  'extensions.uninstall',
  'extensions.restart',
  'extensions.client.failure',
  'extensions.persistent.invoke',
  'extensions.bundle.invoke',
  'extensions.mine.publish',
  'extensions.publish.resume',
  'miniapps.team.publish',
  'miniapps.team.data-spaces.adopt',
  'miniapps.team.data-spaces.bindings.grant',
  'miniapps.team.data-spaces.bindings.revoke',
  'miniapps.visibility.publish',
  'miniapps.visibility.unpublish',
  'miniapps.trash',
  'miniapps.trash.restore',
  'miniapps.trash.purge',
  'miniapps.metadata.update',
  'miniapps.icon.regenerate',
  'extensions.quarantine.dismiss',
  'extensions.quarantine.reenable',
  'music-works.publish',
  'music-works.unpublish',
  'remote.renameDesktop',
  'remote.session.native',
  'remote.session.command',
  'message-actions.copy-link',
  'message-actions.forward',
  'native-chat.forward',
  'native-chat.copy-link',
  'world.forward',
  'self-note.quote.send',
  'selected-text.forward',
  'recordings.analysis',
  'recordings.summary-model-config.set',
  'recordings.generate',
  'recordings.compare.start',
  'recordings.entities.start',
  'recordings.entities.feedback',
  'recordings.entities.feedback.undo',
  'recordings.forward',
  'recordings.copy-link',
  'recordings.presence.capture',
  'recordings.snapshot.save',
  'recordings.import.retry',
  'recordings.import.cancel',
  'recordings.import.session.update-start',
  'recordings.import.session.update-ownership',
  'recordings.import.session.delete',
  'recordings.import.transcription.retry',
  'recordings.speaker.assign-item',
  'recordings.speaker.unassign-item',
  'recordings.speaker.correction.apply',
  'recordings.speaker.correction.undo',
  'speaker-directory.seen',
  'openapi.mcp.retry',
  'team.create',
  'team.join-by-jotmo-id',
  'models.connector.enroll',
  'billing.order.create',
  'miniapps.desktop.bridge',
  'devices.hardware.adopt',
  'devices.hardware.remove-now',
  'devices.sync-settings.set',
])

const EXPLICIT_ORIGIN_REQUIRED_PREFIXES = [
  'bots.manage.webhook.',
  'auth.cancellation.',
  'auth.qr.',
  'auth.sms.',
] as const

function requiresOriginWithoutHeader(operation: string): boolean {
  if (operation.startsWith('self-roles.')) return operation !== 'self-roles.list'
  if (EXPLICIT_ORIGIN_REQUIRED_OPERATIONS.has(operation)) return true
  return EXPLICIT_ORIGIN_REQUIRED_PREFIXES.some(prefix => operation.startsWith(prefix))
}

export function createArkmeHostApi(service: ArkmeService, options: ArkmeHostApiOptions) {
  const dayReviewConfirmation = new DayReviewConfirmation(service)
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const started = performance.now()
    const traceHeader = req.headers[directoryTraceHeader]
    const traceReceivedAt = isDirectoryTraceId(traceHeader) && groupInteractionTraceEnabled() ? Date.now() : undefined
    let phases: string | undefined
    const controller = new AbortController()
    const abortDisconnectedRequest = () => {
      if (!res.writableEnded) controller.abort(new Error('Arkme Browser request disconnected'))
    }
    res.once('close', abortDisconnectedRequest)
    let operationName: string | undefined
    try {
      const confirmationUrl = new URL(req.url ?? '/', `http://localhost:${options.expectedPort}`)
      if (confirmationUrl.searchParams.has(RECORDING_DELETION_CONFIRMATION_QUERY)) {
        operationName = 'recording.deletion.confirmation'
        if (!isLoopback(req.socket.remoteAddress) || ![`localhost:${options.expectedPort}`, `127.0.0.1:${options.expectedPort}`].includes(req.headers.host ?? '')) {
          throw new ArkmePluginError('loopback-required', '请在当前电脑上确认录音删除', false, 403)
        }
        await service.recordingDeletionConfirmations.handle(req, res, confirmationUrl.searchParams.get(RECORDING_DELETION_CONFIRMATION_QUERY)!, controller.signal)
        return
      }
      if (confirmationUrl.searchParams.has('dayReviewConfirmation')) {
        operationName = 'calendar.day-review.confirmation'
        if (!isLoopback(req.socket.remoteAddress) || ![`localhost:${options.expectedPort}`, `127.0.0.1:${options.expectedPort}`].includes(req.headers.host ?? '')) throw new ArkmePluginError('loopback-required', '确认只能从当前本机页面打开', false, 403)
        const id = confirmationUrl.searchParams.get('dayReviewConfirmation')!
        if (req.method === 'GET' && confirmationUrl.searchParams.has('intent')) {
          if (req.headers['sec-fetch-dest'] !== 'document' || req.headers['sec-fetch-mode'] !== 'navigate' || req.headers['sec-fetch-user'] !== '?1') throw new ArkmePluginError('day-review-human-required', '请亲自打开确认页', false, 403)
          const raw = confirmationUrl.searchParams.get('intent')!
          if (raw.length > 24000) throw new ArkmePluginError('invalid-params', '生成参数过大', false, 400)
          const input = JSON.parse(raw) as Record<string, unknown>
          await dayReviewConfirmation.prepare({ ...input, ...parseDayReviewQuery(input) }, confirmationUrl.searchParams.get('action') as 'create' | 'resume' | 'reconcile', controller.signal, id)
        }
        await dayReviewConfirmation.handle(req, res, id); return
      }
      if (req.method !== 'POST') {
        throw new ArkmePluginError('method-not-allowed', '只允许 POST 请求', false, 405)
      }
      if (!options.allowNonLoopback && !isLoopback(req.socket.remoteAddress)) {
        throw new ArkmePluginError('loopback-required', 'Arkme 插件仅允许本机访问', false, 403)
      }
      const origin = req.headers.origin
      if (origin !== undefined) {
        const trust = isOriginTrusted(origin, req.headers.host, options)
        if (trust === 'invalid') {
          throw new ArkmePluginError('origin-invalid', '请求来源无效', false, 403)
        }
        if (trust === 'rejected') {
          throw new ArkmePluginError('origin-rejected', '请求来源不受信任', false, 403)
        }
      }
      const request = await readRequest(req)
      operationName = request.operation
      const params = request.params ?? {}
      if ((request.operation === 'external-ai.local-client.connect'
        || request.operation === 'external-ai.antigravity-remote.status'
        || request.operation === 'external-ai.antigravity-remote.enable'
        || request.operation === 'external-ai.antigravity-remote.disable'
        || request.operation === 'external-ai.antigravity-remote.test-dispatch') && options.allowNonLoopback) {
        throw new ArkmePluginError('external-ai-local-only', '云端网页版不支持自动写入本机客户端配置，请改用手动配置方式', false, 403)
      }
      if ((request.operation === 'external-ai.grants.revoke'
        || request.operation === 'external-ai.oauth.request'
        || request.operation === 'external-ai.oauth.decide'
        || request.operation === 'external-ai.local-client.connect'
        || request.operation === 'external-ai.antigravity-remote.status'
        || request.operation === 'external-ai.antigravity-remote.enable'
        || request.operation === 'external-ai.antigravity-remote.disable'
        || request.operation === 'external-ai.antigravity-remote.test-dispatch')
        && (!isLoopback(req.socket.remoteAddress) || !origin || new URL(origin).host !== req.headers.host)) {
        throw new ArkmePluginError('origin-required', '请在本机即我设置管理外部 AI 授权', false, 403)
      }
      if (request.operation === 'recordings.ai-deletion.settings'
        && (!isLoopback(req.socket.remoteAddress) || !origin || new URL(origin).host !== req.headers.host)) {
        throw new ArkmePluginError('origin-required', '请从本机即我设置管理录音删除权限', false, 403)
      }
      if (request.operation === 'private-interaction.directory' && traceReceivedAt !== undefined
        && isDirectoryTraceId(traceHeader) && isLoopback(req.socket.remoteAddress)) {
        directoryTraceSignals.set(controller.signal, traceHeader)
        groupInteractionTrace('directory-host-received', { traceId: traceHeader, at: traceReceivedAt })
        groupInteractionTrace('directory-host-decoded', { traceId: traceHeader })
      }
      if (['calendar.day-review.create', 'calendar.day-review.resume', 'calendar.day-review.reconcile'].includes(request.operation)) {
        throw new ArkmePluginError('day-review-human-required', '请在宿主确认页亲自确认本次生成', false, 403)
      }
      if (['dictation.transcribe', 'dictation.realtime'].includes(request.operation) && (!isLoopback(req.socket.remoteAddress) || origin === undefined || new URL(origin).host !== req.headers.host)) {
        throw new ArkmePluginError('origin-required', '听写必须从当前本机页面发起', false, 403)
      }
      if ((['team.app.external.share', 'team.app.external.unshare'].includes(request.operation)
        || request.operation === 'team.external' && ['share', 'unshare'].includes(String(params.operation))) && origin === undefined) {
        throw new ArkmePluginError('origin-required', '共享私聊必须从当前 DSH 页面或受信任插件发起', false, 403)
      }
      if (request.operation === 'recordings.device.get' && (!isLoopback(req.socket.remoteAddress) || origin === undefined || new URL(origin).host !== req.headers.host)) {
        throw new ArkmePluginError('local-desktop-required', '录音设备信息仅允许当前本机页面读取', false, 403)
      }
      if ((request.operation === 'account.devices' || request.operation === 'account.devices.summary') && (!isLoopback(req.socket.remoteAddress) || origin === undefined || new URL(origin).host !== req.headers.host)) {
        throw new ArkmePluginError('origin-required', '设备管理必须从当前本机页面或受信任 SDK 发起', false, 403)
      }
      if (request.operation.startsWith('device.lock.') && !isLoopback(req.socket.remoteAddress)) throw new ArkmePluginError('loopback-required', '电脑锁定仅允许本机访问', false, 403)
      if (origin === undefined && requiresOriginWithoutHeader(request.operation)) {
        throw new ArkmePluginError('origin-required', '该敏感操作必须从当前 DSH 页面或受信任来源发起', false, 403)
      }
      if (request.operation.startsWith('app.migration.') && (origin === undefined || !isLoopback(req.socket.remoteAddress))) {
        throw new ArkmePluginError('local-desktop-required', '迁移下载仅允许本机桌面访问', false, 403)
      }
      if (request.operation === 'user.profile.update' && (!isLoopback(req.socket.remoteAddress) || origin === undefined)) {
        throw new ArkmePluginError('origin-required', '资料修改必须从本机设置页面发起', false, 403)
      }
      if (request.operation === 'desktop.screenshot.capture' || request.operation === 'desktop.screenshot.capability') {
        // This local desktop action must remain unavailable to remote clients,
        // even when other Host operations explicitly allow non-loopback access.
        if (!isLoopback(req.socket.remoteAddress)) throw new ArkmePluginError('loopback-required', '截屏仅允许本机访问', false, 403)
        if (origin === undefined) throw new ArkmePluginError('origin-required', '截屏必须从当前 DSH 页面发起', false, 403)
        const url = new URL(origin)
        if (!['http:', 'https:'].includes(url.protocol) || url.host !== req.headers.host) throw new ArkmePluginError('origin-rejected', '截屏必须从当前 DSH 页面发起', false, 403)
      }
      if (request.operation === 'recordings.speaker.evidence.query' && params.action === 'build' && origin === undefined) throw new ArkmePluginError('origin-required', '该敏感变更必须从当前 DSH 页面发起', false, 403)
      if (['recordings.import.strategies.register', 'recordings.import.source-tags.register', 'recordings.import.tasks.register', 'recordings.import.tasks.cancel', 'recordings.import.tasks.fail'].includes(request.operation) && (!isLoopback(req.socket.remoteAddress) || origin === undefined)) {
        throw new ArkmePluginError('origin-required', '录音导入策略登记必须从本机页面发起', false, 403)
      }
      // Content negotiation adds request-scoped progress to the same export
      // owner. No task/status registry, polling, replay or background job exists.
      if (['arko.export', 'data.export'].includes(request.operation) && req.headers.accept === 'application/x-ndjson') {
        const send = (frame: unknown) => {
          if (controller.signal.aborted || res.destroyed) return
          if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' })
          if (!res.write(JSON.stringify(frame) + '\n') && res.writableLength > 16 * 1024) {
            controller.abort(); res.destroy()
          }
        }
        try {
          const value = request.operation === 'data.export'
            ? await service.dataExport(recordExportOptions(params), controller.signal, progress => send({ kind: 'progress', ...progress }))
            : await service.arkoExport(controller.signal, progress => send({ kind: 'progress', ...progress }))
          send({ kind: 'result', value })
        } catch (error) {
          const known = error instanceof ArkmePluginError ? error : undefined
          send({ kind: 'error', error: { code: known?.code ?? 'arko-export-unavailable', message: known?.message ?? '导出失败，请重试', retryable: known?.retryable ?? true } })
        } finally { if (!res.destroyed) res.end() }
        return
      }
      if (request.operation === 'remote.session.observe' || request.operation === 'remote.sessions.observe') {
        const directory = options.accountSessions?.()
        if (!directory) throw new ArkmePluginError('capability-unsupported', '当前运行环境不支持账号会话', false)
        try {
          const notify = (delta?: DshDirectoryDelta) => {
            if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' })
            const directoryDelta = parseDshDirectoryDelta(delta)
            const line = JSON.stringify({ changed: true, ...(directoryDelta === undefined ? {} : { directoryDelta }) }) + '\n'
            if (!res.write(line) && res.writableLength > DSH_DIRECTORY_DELTA_MAX_BYTES + 4096) { controller.abort(); res.destroy() }
          }
          if (request.operation === 'remote.sessions.observe') await directory.observeDirectory(controller.signal, notify)
          else await directory.observe(params, controller.signal, notify)
        } catch (error) {
          if (!res.headersSent) throw error
          if (!res.destroyed) res.write('{"error":"远程连接已断开，请重试"}\n')
        } finally { if (res.headersSent) res.end() }
        return
      }
      if (request.operation === 'calendar.day-review.confirmation') {
        if (origin === undefined) throw new ArkmePluginError('origin-required', '确认状态需要当前页面来源', false, 403)
        writeJson(res, 200, { ok: true, value: await dayReviewConfirmation.status(stringParam(params, 'confirmationId')) }, started)
        return
      }
      if (request.operation.startsWith('recorders.local.')) {
        if (!isLoopback(req.socket.remoteAddress) || origin === undefined
          || new URL(origin).host !== req.headers.host || !['http:', 'https:'].includes(new URL(origin).protocol)) {
          throw new ArkmePluginError('origin-required', '本地设备只能从当前本机页面操作', false, 403)
        }
        if (!options.localRecorder) throw new ArkmePluginError('local-recorder-unavailable', '请升级桌面端以使用本地设备', false, 501)
        writeJson(res, 200, { ok: true, value: await callLocalRecorder(options.localRecorder, request.operation, params, controller.signal, options.localCase) }, started)
        return
      }

      const activeMiniAppDesktopRuntime = request.operation.startsWith('miniapps.desktop.')
        ? (typeof options.miniAppDesktopRuntime === 'function'
          ? options.miniAppDesktopRuntime()
          : options.miniAppDesktopRuntime)
        : undefined
      if (activeMiniAppDesktopRuntime && isLoopback(req.socket.remoteAddress)) {
        const rawAncestor = req.headers['x-arkme-frame-ancestor-origin']
        const ancestorHeader = Array.isArray(rawAncestor) ? rawAncestor[0] : rawAncestor
        if (typeof ancestorHeader === 'string' && ancestorHeader.trim() !== '') {
          activeMiniAppDesktopRuntime.registerAllowedFrameAncestor(ancestorHeader)
        }
      }

      const dispatch = () => measureConversationRead(request.operation, () => dispatchArkmeHostOperation(
        service,
        request.operation,
        params,
        options.updateManager,
        options.extensionManager?.(),
        options.extensionInstallTasks?.(),
        options.ownedExtensionInventory?.(),
        controller.signal,
        options.remoteHost?.(),
        options.desktopQuarantine,
        options.openApiMcpController,
        options.teamService,
        options.remoteUnavailableReason,
        options.accountSessions?.(),
        options.migrationManager,
        activeMiniAppDesktopRuntime,
        options.extensionRuntime,
        options.cloudMarketClient?.(),
        !options.allowNonLoopback
          && options.openDocsExternalUrl !== undefined
          && isLoopback(req.socket.remoteAddress)
          && origin !== undefined
          && [`localhost:${String(options.expectedPort)}`, `127.0.0.1:${String(options.expectedPort)}`].includes(req.headers.host ?? '')
          && (() => {
            try { return new URL(origin).host === req.headers.host } catch { return false }
          })()
          ? {
              handoffOrigin: `http://127.0.0.1:${String(options.expectedPort)}`,
              openExternal: options.openDocsExternalUrl,
            }
          : undefined,
        options.antigravityRemoteController,
        options.localRecorder,
        options.localCase,
      ), measured => { phases = measured }, request.operation === 'source.timeline' && isLoopback(req.socket.remoteAddress)
        ? historyReadTrace(confirmationUrl.searchParams.get('historyTrace')) : undefined)
      const priority = req.headers[readPriorityHeader.toLowerCase()]
      const lane = supportsBackgroundRead(request.operation, params)
        ? priority === 'background' ? 'background-read' : priority === 'interactive' ? 'interactive-read' : undefined
        : undefined
      const value = await (lane === undefined ? dispatch() : service.runWithReadPriority(lane, dispatch))
      writeJson(res, 200, { ok: true, value }, started, phases)
    } catch (error) {
      if (res.writableEnded || res.destroyed || (controller.signal.aborted && res.destroyed)) return
      const normalizedCoordinator = normalizeHostCoordinatorError(error)
      const known = error instanceof ArkmePluginError
        ? error
        : error instanceof ArkmePluginUpdateError
          ? new ArkmePluginError(error.code, error.message, error.retryable, error.retryable ? 503 : 409)
        : error instanceof ArkmeOutgoingCallError
          ? new ArkmePluginError(error.code, error.message, error.retryable, error.code === 'call-active' ? 409 : 400)
        : error instanceof RecordingImportContractError
          ? new ArkmePluginError(error.code, error.message, error.retryable, error.code.endsWith('-conflict') ? 409 : 400)
        : error instanceof DshRemoteError
          ? new ArkmePluginError(error.code, error.message, error.retryable, error.retryable ? 503 : 409)
        : normalizedCoordinator !== undefined
          ? normalizedCoordinator
          : new ArkmePluginError('internal-error', 'Arkme 插件处理失败', true, 500, { cause: error })
      if (known.code === 'internal-error' && !(error instanceof ArkmePluginError)) {
        console.error('dsh-arkme: host_api_internal_error', {
          operation: safeDiagnosticOperationName(operationName),
          httpStatus: known.httpStatus,
          ...extractSafeErrorDiagnostic(error),
        })
      }
      writeJson(res, known.httpStatus, {
        ok: false,
        error: { code: known.code, message: known.message, retryable: known.retryable,
          ...(known.reason === undefined ? {} : { reason: known.reason }),
          ...(known.writeOutcomeUnknown === true ? { writeOutcomeUnknown: true } : {}),
          ...(known.writeOutcome === undefined ? {} : { writeOutcome: known.writeOutcome }),
          ...(known.failureKind === undefined ? {} : { failureKind: known.failureKind }),
          ...(known.retryAfterMillis === undefined ? {} : { retryAfterMillis: known.retryAfterMillis }),
          ...(known.retryScope === undefined ? {} : { retryScope: known.retryScope }),
          ...(known.recovery === undefined ? {} : { recovery: known.recovery }),
          ...(known.imageFailures === undefined ? {} : { imageFailures: known.imageFailures }),
          ...(known.publishReceipt === undefined ? {} : { publishReceipt: known.publishReceipt }),
          ...(known instanceof ArkmeDirectMessageAdmissionError ? { directMessageAdmission: known.admission } : {}) },
      }, started, phases)
    } finally {
      res.off('close', abortDisconnectedRequest)
    }
  }
}

export async function dispatchArkmeHostOperation(
  service: ArkmeService,
  operation: ArkmePluginRequest['operation'] | TeamAppOperation | RecordAppOperation,
  params: Record<string, unknown>,
  updateManager?: Pick<
    ArkmePluginUpdateManager,
    'status' | 'check' | 'acknowledge' | 'install' | 'installStatus'
  >,
  extensionManager?: ArkmeExtensionManager,
  extensionInstallTasks?: ArkmeExtensionInstallTasks,
  ownedExtensionInventory?: ArkmeOwnedExtensionInventory,
  requestSignal?: AbortSignal,
  remoteHost?: DshRemoteHostFacade,
  desktopQuarantine?: Pick<ArkmeDesktopExtensionQuarantine, 'status' | 'dismiss' | 'reenable' | 'health'>,
  openApiMcpController?: Pick<ManagedOpenApiMcpController, 'status' | 'retry'>,
  teamService?: TeamServicePort,
  remoteUnavailableReason?: () => string,
  accountSessions?: DshAccountSessions,
  migrationManager?: AppMigrationManager,
  miniAppDesktopRuntime?: ArkmeDesktopMiniAppRuntime,
  extensionRuntime?: ArkmeExtensionRuntimeInvoker,
  cloudMarketClient?: ArkmeCloudMarketClient,
  docsOpenHandoff?: {
    handoffOrigin?: string
    openExternal?: (url: string) => void | Promise<void>
  },
  antigravityRemoteController?: Pick<
    import('./antigravity-remote-dispatch.js').AntigravityRemoteDispatchController,
    'status' | 'enable' | 'disable' | 'testDispatch'
  >,
  localRecorder?: LocalRecorderOwner,
  localCase?: LocalCaseOwner,
): Promise<unknown> {
  if (operation.startsWith('device.lock.') && Object.keys(params).length !== 0) {
    throw new ArkmePluginError('invalid-params', '锁定操作不接受验证结果或额外参数', false, 400)
  }
  if (operation.startsWith('team.app.')) {
    return await service.executeTeamApp(operation as TeamAppOperation, params, requestSignal)
  }
  if (operation.startsWith('app.migration.') && !migrationManager) {
    throw new ArkmePluginError('migration-unavailable', '迁移下载暂不可用', false, 503)
  }
  if (Object.hasOwn(HOST_ROUTE_TABLE, operation)) {
    return await HOST_ROUTE_TABLE[operation]!({
      service,
      operation,
      params,
      updateManager,
      extensionManager,
      extensionInstallTasks,
      ownedExtensionInventory,
      requestSignal,
      remoteHost,
      desktopQuarantine,
      openApiMcpController,
      teamService,
      remoteUnavailableReason,
      accountSessions,
      migrationManager,
      miniAppDesktopRuntime,
      extensionRuntime,
      cloudMarketClient,
      docsOpenHandoff,
      antigravityRemoteController,
      localRecorder,
      localCase,
    })
  }
  throw new ArkmePluginError('operation-unknown', '不支持的Arkme 插件操作', false, 404)
}
