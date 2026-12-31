import { randomBytes } from 'node:crypto'
import { MINIAPP_AUDIT_DARK_THEME } from '../audit-probe.js'
import { SystemAccountBridgeError, type SystemAccountPreparedAction } from '../system-account-host-bridge.js'
import {
  ARKME_MINIAPP_LIMITS,
  DESKTOP_MINIAPP_BRIDGE_VERSION,
  classifyMiniAppViewportSizeClass,
  type MiniAppNotificationRecord,
} from '../types.js'
import {
  handleActivityMethod,
  handleConversationListCommonGroups,
  handleLocalNotificationMethod,
  parseCommonGroupItem,
  withDefaultScheduleTimezone,
  hasCommonGroupsBridgeGrant,
  type BridgeActivityHost,
  type BridgeCommonGroupsHost,
} from './bridge-activity-notifications.js'
import {
  handleCollectionMethod,
  handleLocalStoreMethod,
  handleStorageMethod,
  handleTeamCollectionMethod,
  mapTeamCollectionError,
  type BridgeStorageHost,
} from './bridge-storage.js'
import {
  proxyTeamAgentResponseAvatars,
  type AvatarProxyHost,
} from './http-server.js'
import {
  METHOD_TO_OPERATION_ID,
  METHOD_TO_REQUIRED_SCOPE,
  cloneWireGrant,
  extractStrictPositiveTeamId,
  highRiskConfirmationInfo,
  isDesktopAllOnlyGrantScope,
  isDesktopChatReadGrantScope,
  isDesktopTeamRangeGrantScope,
  validateEventBridgeParams,
  validateTeamAgentBridgeParams,
} from './open-policy.js'
import {
  BATCH_CONFIRM_THRESHOLD,
  CONFIRMATION_TTL_MS,
  DEFAULT_THEME_TOKENS,
  DESKTOP_UNSUPPORTED_MEDIA_MESSAGES,
  MINIAPP_ID_RE,
  MINIAPP_TRUSTED_TASK_FORM_URL_RE,
  TASK_FORM_OPEN_RATE_LIMIT_MAX,
  TASK_FORM_OPEN_RATE_WINDOW_MS,
  defaultDesktopTimeZone,
  isPlainObject,
  openTrustedTaskFormExternalUrl,
  resolveMiniAppTaskFormUrl,
  sanitizeLaunchParams,
  sha256Hex,
  stableCanonicalJson,
  type ArkmeDesktopMiniAppRuntimeOptions,
  type DesktopMiniAppBridgeCallResult,
  type DesktopMiniAppGrantInput,
  type DesktopMiniAppSessionInternal,
  type DesktopMiniAppSessionSummary,
  type PendingConfirmation,
} from './types.js'

export interface BridgeDispatchHost extends AvatarProxyHost, BridgeActivityHost, BridgeCommonGroupsHost, BridgeStorageHost {
  readonly options: ArkmeDesktopMiniAppRuntimeOptions
  readonly pendingConfirmations: Map<string, PendingConfirmation>
  readonly lastSurfaceRefreshAtBySession: Map<string, number>
  pruneExpiredConfirmations(): void
  hasBoundConversationChatRead(session: DesktopMiniAppSessionInternal): boolean
  getSystemCloudGrantWriteSeq?(installationId: string, version: string, webSha256: string): number
  resyncVerifiedSystemCloudGrants?(
    session: DesktopMiniAppSessionInternal,
    writeSeqBefore?: number,
    signal?: AbortSignal,
  ): Promise<boolean>
  confirmGrants(input: {
    sessionId: string
    grants?: DesktopMiniAppGrantInput[]
    toggle?: {
      scope: string
      enabled: boolean
      range?: DesktopMiniAppGrantInput['range']
      allowed_team_ids?: number[]
      allowed_chat_session_uids?: string[]
    }
    expectedGrantRevision?: number
    deferScopes?: string[]
    acknowledgePublicSocial?: boolean
    signal?: AbortSignal
  }): Promise<DesktopMiniAppSessionSummary>
}

export async function executeHandleBridgeCallWithSession(
  host: BridgeDispatchHost,
  
  session: DesktopMiniAppSessionInternal,
  input: {
    sessionId: string
    visitId?: string
    envelope: Record<string, unknown>
    confirmationToken?: string
    preferInHostTaskForm?: boolean
    signal?: AbortSignal
  },
): Promise<DesktopMiniAppBridgeCallResult> {

  const envelope = input.envelope
  const effectiveGrants = session.grantsConfirmed ? session.grantedPermissions : []
  const isStrictIsolated = session.privacyTier === 'strict_isolated'
  const baseCapabilities = [
      'mp.ui.confirm', 'mp.ui.actionSheet', 'mp.ui.pickDate', 'mp.ui.pickTime', 'mp.ui.pickOption', 'mp.ui.setBackButton', 'mp.ui.stopPullRefresh',
      'mp.ui.toast', 'mp.ui.setTitle', 'mp.ui.setOrientation', 'mp.ui.getTheme', 'mp.ui.shareMiniApp', 'mp.ui.saveImage', 'mp.ui.openTaskForm', 'mp.ui.openMiniApp',
      'mp.ui.openPhotoGallery', 'mp.ui.saveHostMedia', 'mp.ui.openEvidence', 'mp.ui.openRelationshipDossier', 'mp.ui.askArko', 'mp.ui.close',
      'mp.host.getSupportedActions', 'mp.host.dispatchAction',
      'mp.device.haptic', 'mp.device.getInfo', 'mp.device.getLayout', 'mp.audio.playSfx',
      'mp.local.get', 'mp.local.set', 'mp.local.remove', 'mp.local.listKeys', 'mp.local.getMeta', 'mp.local.clear',
      'mp.storage.get', 'mp.storage.set', 'mp.storage.remove', 'mp.storage.listKeys', 'mp.storage.getMeta', 'mp.storage.commitMigration',
      'mp.collection.upsert', 'mp.collection.delete', 'mp.collection.query', 'mp.collection.sync', 'mp.collection.beginMigration', 'mp.collection.commitMigration', 'mp.collection.abortMigration',
      'mp.teamCollection.upsert', 'mp.teamCollection.delete', 'mp.teamCollection.query', 'mp.teamCollection.sync', 'mp.teamCollection.listMounts', 'mp.teamCollection.attendanceWifiCheck', 'mp.teamCollection.attendancePunch', 'mp.teamCollection.attendanceRemind',
      'mp.location.getPermissionStatus', 'mp.location.requestPermission', 'mp.location.attest',
      'mp.ai.complete',
      'mp.notification.getPermissionStatus', 'mp.notification.requestPermission',
      'mp.notification.send', 'mp.notification.schedule.upsert', 'mp.notification.schedule.list', 'mp.notification.schedule.delete', 'mp.notification.history',
      'mp.activity.capabilities', 'mp.activity.begin', 'mp.activity.emit', 'mp.activity.end',
      'mp.data.topic.list', 'mp.data.topic.resolve',
      'mp.data.record.query', 'mp.data.record.search', 'mp.data.record.batchGet', 'mp.data.record.create',
      'mp.data.stats.summary', 'mp.data.stats.activeTime', 'mp.data.stats.longRecords', 'mp.data.stats.keywords', 'mp.data.stats.keywordRecords',
      'mp.data.calendar.buckets', 'mp.data.calendar.heat', 'mp.data.calendar.dayRecords', 'mp.data.calendar.firstRecord',
      'mp.data.location.query',
      'mp.data.person.resolve',
      'mp.data.recording.query', 'mp.data.recording.batchGet', 'mp.data.recording.transcript', 'mp.data.recording.summaries', 'mp.data.recording.summaryRead', 'mp.data.recording.resolveSpeakers',
      'mp.data.call.query', 'mp.data.call.batchGet', 'mp.data.call.transcript',
      'mp.data.chat.listConversations', 'mp.data.chat.queryConversations', 'mp.data.chat.resolveConversations', 'mp.data.chat.queryMessages', 'mp.data.chat.searchMessages', 'mp.data.chat.batchGetMessages', 'mp.data.chat.readContext', 'mp.data.chat.listMembers', 'mp.data.chat.listMessageSources', 'mp.data.chat.readMessageChanges', 'mp.data.chat.readMessageContent', 'mp.data.chat.stats',
      'mp.data.anniversary.home.get', 'mp.data.anniversary.detail.get', 'mp.data.anniversary.evidence.open', 'mp.data.anniversary.models.get', 'mp.data.anniversary.progress.get',
      'mp.data.anniversary.candidate.confirm', 'mp.data.anniversary.candidate.dismiss', 'mp.data.anniversary.item.create', 'mp.data.anniversary.item.delete',
      'mp.data.anniversary.analysis.refresh', 'mp.data.anniversary.analysis.stop', 'mp.data.anniversary.model.activate',
      'mp.data.dayReview.capabilities', 'mp.data.dayReview.monthStatus', 'mp.data.dayReview.state', 'mp.data.dayReview.result', 'mp.data.dayReview.models', 'mp.data.dayReview.prompts', 'mp.data.dayReview.source', 'mp.data.dayReview.evidence',
      'mp.data.dayReview.create', 'mp.data.dayReview.resume',
      'mp.data.arrangement.query', 'mp.data.arrangement.batchGet', 'mp.data.arrangement.create', 'mp.data.arrangement.update', 'mp.data.arrangement.transition', 'mp.data.arrangement.delete',
      'mp.data.event.catalog.list', 'mp.data.event.stream.query', 'mp.data.event.detail.get',
      'mp.data.event.note.create', 'mp.data.event.record.feedback', 'mp.data.event.subscription.set',
      'mp.data.event.rule.draft', 'mp.data.event.rule.confirm', 'mp.data.event.rule.update', 'mp.data.event.rule.delete',
      'mp.data.event.settings.getSourceScope', 'mp.data.event.settings.setSourceScope',
      'mp.data.event.model.list', 'mp.data.event.model.mutate',
      'mp.data.event.process.trigger', 'mp.data.event.process.recalibrate',
      'mp.data.entity.home.page', 'mp.data.entity.detail.get', 'mp.data.entity.records.list',
      'mp.data.entity.update', 'mp.data.entity.delete',
      'mp.data.entity.cleanup.overview', 'mp.data.entity.cleanup.scanStart', 'mp.data.entity.cleanup.scanStatus',
      'mp.data.entity.cleanup.items', 'mp.data.entity.cleanup.applyReversible',
      'mp.data.entity.cleanup.mergeDuplicates', 'mp.data.entity.cleanup.rollback',
      'mp.data.teamAgent.query', 'mp.data.teamAgent.mutate', 'mp.data.teamAgent.manage',
      'mp.data.teamIntake.query', 'mp.data.teamIntake.mutate', 'mp.data.teamIntake.manage',
      ...(session.trustTier === 'system' && session.systemSlug === 'contacts'
        ? ['mp.data.contacts.query', 'mp.data.contacts.mutate']
        : []),
      ...(session.trustTier === 'system' && session.systemSlug === 'mail'
        ? ['mp.data.mail.query', 'mp.data.mail.mutate']
        : []),
      'mp.data.dingtalkArchive.bindQuery', 'mp.data.dingtalkArchive.bindMutate', 'mp.data.dingtalkArchive.boundQuery', 'mp.data.dingtalkArchive.boundMutate',
      'mp.data.wechatImport.query', 'mp.data.wechatImport.manage',
      'mp.data.dingtalkArchive.query', 'mp.data.dingtalkArchive.manage',
      'mp.importJob.pickDirectory', 'mp.importJob.pickPackage', 'mp.importJob.start',
      'mp.importJob.list', 'mp.importJob.pause', 'mp.importJob.resume', 'mp.importJob.cancel',
      'mp.conversation.getContext', 'mp.conversation.getMountSettings', 'mp.conversation.listCommonGroups',
      'mp.host.getSupportedActions', 'mp.host.dispatchAction',
      'mp.cache.get', 'mp.cache.set', 'mp.cache.remove', 'mp.cache.getMeta', 'mp.cache.clear',
      'mp.surface.refresh',
      ...(session.trustTier === 'system'
        ? [
            'mp.systemAccount.getSnapshot',
            'mp.systemAccount.controlDesktop',
            'mp.systemAccount.setDesktopMute',
            'mp.systemAccount.logoutDevice',
            'mp.systemAccount.logoutDevicesBatch',
            'mp.systemAccount.forgetDevice',
            'mp.systemAccount.forgetDevicesBatch',
            'mp.systemAccount.revokeExternalCredential',
            'mp.systemAccount.listAccessAudit',
            'mp.systemAccount.listEvents',
            'mp.systemAccount.listTrusted',
            'mp.systemAccount.openFileTransfer',
          ]
        : []),
      ...(session.trustTier === 'system' && session.systemSlug === 'hardware-devices'
        ? [
            'mp.systemHardware.getCapabilities',
            'mp.systemHardware.getSnapshot',
            'mp.systemHardware.invoke',
          ]
        : []),
    ].filter((m) => !isStrictIsolated || (!m.startsWith('mp.ai.') && !m.startsWith('mp.activity.') && !m.startsWith('mp.notification.') && !m.startsWith('mp.cache.') && !m.startsWith('mp.location.')))
  const capabilitiesPayload = {
    platform: 'desktop-preview',
    bridgeVersion: DESKTOP_MINIAPP_BRIDGE_VERSION,
    privacy_tier: session.privacyTier ?? 'standard',
    capabilities: baseCapabilities.map((method) => ({ method, version: DESKTOP_MINIAPP_BRIDGE_VERSION })),
    extension_id: session.extensionId,
    app_version: session.version,
    granted_permissions: effectiveGrants.map((g) => g.scope),
    grants: effectiveGrants.map((g) => cloneWireGrant(g)),
    theme: session.display?.theme === 'dark'
      ? { ...MINIAPP_AUDIT_DARK_THEME, scheme: 'dark' as const }
      : { ...DEFAULT_THEME_TOKENS, scheme: 'light' as const },
  }

  const boundChatReadAuthorized = session.conversationContext
    ? host.hasBoundConversationChatRead(session)
    : undefined
  if (envelope.type === 'ready') {
    return {
      reply: {
        v: 1, type: 'capabilities', source: 'host', target: 'web',
        method: 'capabilities.changed', params: capabilitiesPayload,
      },
      ...(boundChatReadAuthorized === undefined ? {} : { conversationChatReadAuthorized: boundChatReadAuthorized }),
    }
  }

  const id = typeof envelope.id === 'string' ? envelope.id : ''
  const method = typeof envelope.method === 'string' ? envelope.method : ''
  const params = (envelope.params && typeof envelope.params === 'object' && !Array.isArray(envelope.params) ? envelope.params : {}) as Record<string, unknown>

  const okReply = (data: unknown): DesktopMiniAppBridgeCallResult => ({
    reply: {
      v: 1, type: 'response', id, source: 'host', target: 'web', method,
      result: { ok: true, data, error: null, meta: {} },
    },
    ...(boundChatReadAuthorized === undefined ? {} : { conversationChatReadAuthorized: boundChatReadAuthorized }),
  })
  const errReply = (code: string, message: string, meta: Record<string, unknown> = {}): DesktopMiniAppBridgeCallResult => ({
    reply: {
      v: 1, type: 'response', id, source: 'host', target: 'web', method,
      result: { ok: false, data: null, error: { code, message }, meta },
    },
    ...(boundChatReadAuthorized === undefined ? {} : { conversationChatReadAuthorized: boundChatReadAuthorized }),
  })

  if (method === '__bridge.capabilities.get') return okReply(capabilitiesPayload)
  if (
    isStrictIsolated &&
    (method.startsWith('mp.activity.') ||
      method.startsWith('mp.ai.') ||
      method.startsWith('mp.pipeline.') ||
      method.startsWith('mp.notification.') ||
      method.startsWith('mp.room.') ||
      method.startsWith('mp.cache.') ||
      method.startsWith('mp.location.'))
  ) {
    return errReply('permission_denied', 'privacy_tier="strict_isolated" 小程序禁止调用活动足迹、AI、管线、通知、多人房间、定位证明或持久化缓存能力')
  }
  if (method === 'mp.location.getPermissionStatus') {
    const declared = session.permissions.some((p) => p.scope === 'location:attest')
    return okReply({
      declared,
      granted: false,
      miniapp_granted: false,
      os_status: 'unsupported',
      supported: false,
    })
  }
  if (method === 'mp.location.requestPermission' || method === 'mp.location.attest') {
    const declared = session.permissions.some((p) => p.scope === 'location:attest')
    if (!declared) {
      return errReply('permission_denied', '该小程序未在 manifest 中声明当前位置证明权限（location:attest）')
    }
    return errReply('location_unavailable', '当前桌面端不支持前台定位证明，请在手机端完成外勤定位打卡')
  }
  if (method === 'mp.ui.openPhotoGallery') {
    return okReply({ opened: true })
  }
  if (method === 'mp.ui.saveHostMedia') {
    return okReply({ saved: true })
  }
  if (method === 'mp.surface.refresh') {
    if (session.trustTier !== 'system') {
      return errReply('permission_denied', 'mp.surface.refresh 仅对官方签名的系统小程序开放')
    }
    const nowMs = Date.now()
    const lastRefreshAt = host.lastSurfaceRefreshAtBySession.get(session.sessionId) ?? 0
    if (nowMs - lastRefreshAt < 1_000) {
      return okReply({ ok: true, throttled: true })
    }
    host.lastSurfaceRefreshAtBySession.set(session.sessionId, nowMs)
    return { ...okReply({ ok: true }), refreshSurfaces: true }
  }
  if (
    method === 'mp.importJob.pickDirectory' ||
    method === 'mp.importJob.pickPackage' ||
    method === 'mp.importJob.start' ||
    method === 'mp.importJob.list' ||
    method === 'mp.importJob.pause' ||
    method === 'mp.importJob.resume' ||
    method === 'mp.importJob.cancel'
  ) {
    const bridge = host.options.chatArchiveBridge
    if (!bridge) {
      return errReply('bridge_unsupported', '当前桌面宿主未启用聊天记录本地导入引擎')
    }
    if (session.sourceKind !== 'cloud' || !MINIAPP_ID_RE.test(session.extensionId)) {
      return errReply('permission_denied', '仅云端验签的即我官方小程序可使用本地导入引擎')
    }
    const hasDingManage = session.grantedPermissions.some((g) => g.scope === 'dingtalk_archive:manage')
    const hasDingRead = session.grantedPermissions.some((g) => g.scope === 'dingtalk_archive:read')
    const hasWxManage = session.grantedPermissions.some((g) => g.scope === 'wechat_import:manage')
    const hasWxRead = session.grantedPermissions.some((g) => g.scope === 'wechat_import:read')
    if ((hasDingManage || hasDingRead) && (hasWxManage || hasWxRead)) {
      return errReply('permission_denied', 'wechat_import:* 与 dingtalk_archive:* 权限不可混用')
    }
    const inferredSource: 'dingtalk' | 'wechat' =
      method === 'mp.importJob.pickDirectory'
        ? 'dingtalk'
        : method === 'mp.importJob.pickPackage'
          ? 'wechat'
          : params.source === 'wechat' || (typeof params.jobId === 'string' && params.jobId.startsWith('wx-'))
            ? 'wechat'
            : 'dingtalk'
    if (inferredSource === 'dingtalk') {
      if (!isStrictIsolated) {
        return errReply('permission_denied', 'dingtalk_archive:* 要求小程序声明 privacy_tier="strict_isolated"')
      }
      if (method === 'mp.importJob.list') {
        if (!hasDingRead) {
          return errReply('permission_denied', '缺少读取导入任务列表所需权限')
        }
      } else if (!hasDingManage || !hasDingRead) {
        return errReply('permission_denied', '执行钉钉本地导入需要同时授予 dingtalk_archive:read 与 dingtalk_archive:manage')
      }
    } else if (method === 'mp.importJob.list') {
      if (!hasWxRead) {
        return errReply('permission_denied', '缺少读取导入任务列表所需权限')
      }
    } else if (!hasWxManage || !hasWxRead) {
      return errReply('permission_denied', '执行微信本地导入需要同时授予 wechat_import:read 与 wechat_import:manage')
    }
    const opId =
      method === 'mp.importJob.list'
        ? (inferredSource === 'dingtalk' ? 'queryDingtalkArchive' : 'queryWechatImport')
        : (inferredSource === 'dingtalk' ? 'manageDingtalkArchive' : 'manageWechatImport')
    try {
      const authRes = await host.options.extensionPost<Record<string, unknown>>(
        '/api/v1/extensions/runtime/authorize',
        {
          installation_id: session.installationId,
          extension_id: session.extensionId,
          version: session.version,
          web_sha256: session.webSha256,
          operation_id: opId,
          request_id: `dsh_${randomBytes(12).toString('hex')}`,
        },
        input.signal,
      )
      if (authRes?.allowed !== true) {
        return errReply('permission_denied', '服务端运行时鉴权拒绝本地导入操作')
      }
    } catch (error) {
      return errReply('permission_denied', error instanceof Error ? error.message : '服务端运行时鉴权失败')
    }
    if (method === 'mp.importJob.list') {
      const jobs = bridge.listImportJobs ? await bridge.listImportJobs(inferredSource) : []
      return okReply({ jobs })
    }
    try {
      if (method === 'mp.importJob.pickDirectory') {
        if (!bridge.pickImportDirectory) return errReply('bridge_unsupported', '当前端不支持选择本地目录')
        const preflight = await bridge.pickImportDirectory('dingtalk')
        return okReply(preflight ? (preflight as unknown as Record<string, unknown>) : { cancelled: true })
      }
      if (method === 'mp.importJob.pickPackage') {
        if (!bridge.pickImportPackage) return errReply('bridge_unsupported', '当前端不支持选择本地备份包')
        const preflight = await bridge.pickImportPackage('wechat')
        return okReply(preflight ? (preflight as unknown as Record<string, unknown>) : { cancelled: true })
      }
      if (method === 'mp.importJob.start') {
        if (!bridge.startImportJob) return errReply('bridge_unsupported', '当前端不支持启动导入任务')
        const jobId = typeof params.jobId === 'string' ? params.jobId.trim() : ''
        if (!jobId) return errReply('invalid_request', 'jobId 不能为空')
        const selectedChatIds = Array.isArray(params.selectedChatIds)
          ? params.selectedChatIds.filter((x): x is string => typeof x === 'string')
          : undefined
        const includeFiles = typeof params.includeFiles === 'boolean' ? params.includeFiles : undefined
        const progress = await bridge.startImportJob({
          source: inferredSource,
          jobId,
          ...(selectedChatIds ? { selectedChatIds } : {}),
          ...(includeFiles !== undefined ? { includeFiles } : {}),
        })
        return okReply(progress as unknown as Record<string, unknown>)
      }
      if (method === 'mp.importJob.pause') {
        if (!bridge.pauseImportJob) return errReply('bridge_unsupported', '当前端不支持暂停导入')
        const jobId = typeof params.jobId === 'string' ? params.jobId.trim() : ''
        if (!jobId) return errReply('invalid_request', 'jobId 不能为空')
        const progress = await bridge.pauseImportJob(jobId)
        return okReply(progress as unknown as Record<string, unknown>)
      }
      if (method === 'mp.importJob.resume') {
        if (!bridge.resumeImportJob) return errReply('bridge_unsupported', '当前端不支持恢复导入')
        const jobId = typeof params.jobId === 'string' ? params.jobId.trim() : ''
        if (!jobId) return errReply('invalid_request', 'jobId 不能为空')
        const progress = await bridge.resumeImportJob(jobId)
        return okReply(progress as unknown as Record<string, unknown>)
      }
      if (method === 'mp.importJob.cancel') {
        if (!bridge.cancelImportJob) return errReply('bridge_unsupported', '当前端不支持取消导入')
        const jobId = typeof params.jobId === 'string' ? params.jobId.trim() : ''
        if (!jobId) return errReply('invalid_request', 'jobId 不能为空')
        await bridge.cancelImportJob(jobId)
        return okReply({ cancelled: true, jobId })
      }
    } catch (error) {
      return errReply('handler_error', error instanceof Error ? error.message : String(error))
    }
  }
  if (method === 'mp.ui.getTheme') {
    return okReply(
      session.display?.theme === 'dark'
        ? { ...MINIAPP_AUDIT_DARK_THEME, scheme: 'dark' as const }
        : { ...DEFAULT_THEME_TOKENS, scheme: 'light' as const },
    )
  }
  if (method === 'mp.ui.openMiniApp') {
    if (!session.grantsConfirmed && session.permissions.length > 0) {
      return errReply('permission_denied', '请先完成小程序权限确认后再跳转其他小程序')
    }
    if (!isPlainObject(envelope.params)) {
      return errReply('invalid_request', 'mp.ui.openMiniApp 参数必须为普通 JSON 对象')
    }
    const targetExtId = typeof params.extension_id === 'string' ? params.extension_id.trim().toLowerCase() : ''
    if (!MINIAPP_ID_RE.test(targetExtId)) {
      return errReply('invalid_request', 'mp.ui.openMiniApp 需要合法的已上架小程序 extension_id')
    }
    let targetVersion: string | undefined
    if (params.version !== undefined && params.version !== null) {
      if (typeof params.version !== 'string') {
        return errReply('invalid_request', 'mp.ui.openMiniApp version 必须为字符串')
      }
      const trimmedVer = params.version.trim()
      if (!trimmedVer || trimmedVer.length > 64) {
        return errReply('invalid_request', 'mp.ui.openMiniApp version 不能为空且长度不超过 64')
      }
      targetVersion = trimmedVer
    }
    const targetLaunchParams = isPlainObject(params.launch_params) ? sanitizeLaunchParams(params.launch_params) : undefined
    return okReply({
      opened: true,
      extension_id: targetExtId,
      ...(targetVersion ? { version: targetVersion } : {}),
      ...(targetLaunchParams ? { launch_params: targetLaunchParams } : {}),
    })
  }
  if (method === 'mp.device.haptic' || method === 'mp.audio.playSfx') {
    return okReply({ ok: true, supported: false })
  }
  // Non-iframe / direct RPC fallback (live iframe sessions are answered locally by the injected bridge Layout Adapter).
  if (method === 'mp.device.getInfo') {
    const responsive = session.display?.layout === 'responsive'
    const width = responsive ? 1120 : (session.display?.orientation === 'landscape' ? 844 : 390)
    const height = responsive ? 800 : (session.display?.orientation === 'landscape' ? 430 : 760)
    return okReply({
      platform: 'desktop-preview',
      host_kind: 'desktop',
      os_version: process.platform,
      screen_width: width,
      screen_height: height,
      dpr: 1,
      language: 'zh-CN',
      timezone: defaultDesktopTimeZone(),
      online: true,
      dark_mode: session.display?.theme === 'dark',
      reduced_motion: false,
      pointer: 'fine',
      hover: true,
      size_class: classifyMiniAppViewportSizeClass(width),
    })
  }
  if (method === 'mp.device.getLayout') {
    const responsive = session.display?.layout === 'responsive'
    const width = responsive ? 1120 : (session.display?.orientation === 'landscape' ? 844 : 390)
    const height = responsive ? 800 : (session.display?.orientation === 'landscape' ? 430 : 760)
    return okReply({
      viewport_width: width,
      viewport_height: height,
      safe_area: { top: 0, bottom: 0, left: 0, right: 0 },
      capsule_rect: { x: 0, y: 0, width: 0, height: 0 },
      orientation: width > height ? 'landscape' : 'portrait',
      immersive: session.display?.immersive === true,
      size_class: classifyMiniAppViewportSizeClass(width),
      host_kind: 'desktop',
      layout_mode: responsive ? 'responsive' : 'compact',
      size_mode: responsive ? 'wide' : 'compact',
    })
  }
  if (method === 'mp.ui.setOrientation') {
    const rawOrient = typeof params.orientation === 'string' ? params.orientation.trim().toLowerCase() : ''
    if (rawOrient !== 'portrait' && rawOrient !== 'landscape' && rawOrient !== 'auto') {
      return errReply('invalid_request', 'orientation 仅支持 portrait、landscape 或 auto')
    }
    return okReply({ orientation: rawOrient, applied: true })
  }
  if (method === 'mp.ui.askArko') {
    const prompt = typeof params.prompt === 'string' ? params.prompt.trim() : ''
    if (!prompt) {
      return errReply('invalid_request', 'mp.ui.askArko 需要非空 prompt')
    }
    return okReply({ opened: true })
  }
  if (method === 'mp.ui.openTaskForm') {
    if (!session.grantsConfirmed && session.permissions.length > 0) {
      return errReply('permission_denied', '请先完成小程序权限确认后再打开收集表单')
    }
    if (!isPlainObject(envelope.params)) {
      return errReply('invalid_request', 'mp.ui.openTaskForm 参数必须为普通 JSON 对象')
    }
    const env: 'prod' | 'test' = host.options.environment === 'test' ? 'test' : 'prod'
    const url = resolveMiniAppTaskFormUrl(params.code, env)
    if (!url) {
      return errReply('invalid_request', '表单 code 格式无效（仅允许 4..64 位字母、数字、下划线或连字符）')
    }
    const now = Date.now()
    session.taskFormOpenTimestamps = session.taskFormOpenTimestamps.filter((ts) => now - ts < TASK_FORM_OPEN_RATE_WINDOW_MS)
    if (session.taskFormOpenTimestamps.length >= TASK_FORM_OPEN_RATE_LIMIT_MAX) {
      const oldest = session.taskFormOpenTimestamps[0] ?? now
      const retryAfterMs = Math.max(1, TASK_FORM_OPEN_RATE_WINDOW_MS - (now - oldest))
      return errReply('rate_limited', '打开收集表单过于频繁，请稍后再试', { retry_after_ms: retryAfterMs })
    }
    session.taskFormOpenTimestamps.push(now)
    const code = params.code as string
    const supportsInHostShareCode = /^[A-Za-z0-9_-]{6,32}$/.test(code)
    if (input.preferInHostTaskForm === true && supportsInHostShareCode) {
      return {
        ...okReply({ opened: true, mode: 'in_host_float', code, url }),
        openUrl: url,
        mountTaskFormCode: code,
      }
    }
    if (typeof host.options.openExternalUrl === 'function') {
      try {
        await host.options.openExternalUrl(url)
      } catch (error) {
        return errReply('handler_error', error instanceof Error ? error.message : '打开收集表单失败')
      }
      return okReply({ opened: true, code, url })
    }
    return {
      ...okReply({ opened: true, code, url }),
      openUrl: url,
    }
  }
  if (method === 'mp.host.getSupportedActions') {
    const actions: string[] = []
    const convCtx = session.conversationContext
    if (
      convCtx &&
      (convCtx.kind === 'direct' || convCtx.kind === 'team_channel') &&
      typeof convCtx.chatSessionUid === 'string' &&
      convCtx.chatSessionUid.trim() !== '' &&
      hasCommonGroupsBridgeGrant(host, session)
    ) {
      actions.push('open_common_group')
    }
    return okReply({ actions })
  }
  if (method === 'mp.host.dispatchAction') {
    const action = typeof params.action === 'string' ? params.action.trim() : ''
    if (action === 'open_common_group') {
      if (!session.grantsConfirmed && session.permissions.length > 0) {
        return errReply('permission_denied', '请先完成小程序权限确认后再打开共同群聊')
      }
      if (!hasCommonGroupsBridgeGrant(host, session)) {
        return errReply('permission_denied', '缺少打开共同群聊所需的 conversation:mount 与 chat:common_groups.read 权限')
      }
      const convCtx = session.conversationContext
      if (!convCtx || (convCtx.kind !== 'direct' && convCtx.kind !== 'team_channel') || !convCtx.chatSessionUid?.trim()) {
        return errReply('invalid_request', '当前会话未绑定私聊或团队双向通道上下文')
      }
      const payloadObj = isPlainObject(params.payload) ? params.payload : {}
      const groupToken = typeof payloadObj.group_token === 'string' ? payloadObj.group_token.trim() : ''
      if (!groupToken) {
        return errReply('invalid_request', 'open_common_group 需要非空 group_token')
      }
      const target = session.commonGroupTokens.get(groupToken)
      if (!target) {
        return errReply('not_found', '共同群聊令牌无效或已过期，请刷新列表后重试')
      }
      if (typeof host.options.resolveCommonGroupTarget !== 'function') {
        return errReply('bridge_unsupported', '当前桌面容器未注册共同群聊导航处理器')
      }
      const dismiss = params.dismiss !== false
      const rawChatUid = convCtx.chatSessionUid.trim()
      const hostChatUid = convCtx.kind === 'team_channel' && !rawChatUid.startsWith('team_conv:')
        ? `team_conv:${rawChatUid}`
        : rawChatUid
      // F1: Live re-verification against the bound conversation before navigating so
      // revoked/departed groups always follow the `removed` contract rather than trusting stale cache.
      const verifyRes = await host.options.runtimeInvoke(
        {
          installation_id: session.installationId,
          extension_id: session.extensionId,
          version: session.version,
          web_sha256: session.webSha256,
          operation_id: 'queryCommonGroups',
          input: {
            chat_session_uid: hostChatUid,
            ...(convCtx.kind === 'team_channel' && convCtx.teamSide ? { team_side: convCtx.teamSide } : {}),
            known_group_uids: [target.chatSessionUid],
          },
          request_id: `dsh_${randomBytes(12).toString('hex')}`,
        },
        input.signal,
      )
      if (!verifyRes.ok) {
        if (verifyRes.code === 'not_found' || verifyRes.code === 'forbidden' || verifyRes.code === 'permission_denied') {
          session.commonGroupTokens.delete(groupToken)
          session.commonGroupTokenByUid.delete(target.chatSessionUid)
          return okReply({ accepted: false, status: 'removed', data: { status: 'removed' } })
        }
        return errReply(verifyRes.code || 'handler_error', verifyRes.message || '校验共同群聊资格失败')
      }
      const verifyObj = isPlainObject(verifyRes.result) ? verifyRes.result : {}
      const removedUidSet = new Set(
        (Array.isArray(verifyObj.removed) ? verifyObj.removed : [])
          .filter((entry): entry is string => typeof entry === 'string')
          .map((entry) => entry.trim()),
      )
      const verifyItems = Array.isArray(verifyObj.items) ? verifyObj.items : []
      const matchedRaw = verifyItems.find(
        (entry) => isPlainObject(entry) && typeof entry.chat_session_uid === 'string' && entry.chat_session_uid.trim() === target.chatSessionUid,
      )
      if (!matchedRaw || !isPlainObject(matchedRaw) || removedUidSet.has(target.chatSessionUid)) {
        session.commonGroupTokens.delete(groupToken)
        session.commonGroupTokenByUid.delete(target.chatSessionUid)
        return okReply({ accepted: false, status: 'removed', data: { status: 'removed' } })
      }
      const parsedTarget = parseCommonGroupItem(matchedRaw, groupToken)
      if (!parsedTarget) {
        session.commonGroupTokens.delete(groupToken)
        session.commonGroupTokenByUid.delete(target.chatSessionUid)
        return okReply({ accepted: false, status: 'removed', data: { status: 'removed' } })
      }
      session.commonGroupTokens.set(groupToken, parsedTarget.target)
      try {
        const resolvedSource = await host.options.resolveCommonGroupTarget(parsedTarget.target, input.signal)
        return {
          ...okReply({ accepted: true, status: 'opened', data: { status: 'opened' } }),
          openConversationSource: resolvedSource,
          dismissAfterAction: dismiss,
        }
      } catch (error) {
        const errObj = error && typeof error === 'object'
          ? (error as { code?: unknown; httpStatus?: unknown; upstreamStatus?: unknown; status?: unknown })
          : undefined
        const errCode = typeof errObj?.code === 'string' ? errObj.code : ''
        const statusCode = Number(errObj?.httpStatus ?? errObj?.upstreamStatus ?? errObj?.status ?? 0)
        if (
          errCode !== 'common-group-lookup-truncated' &&
          (statusCode === 403 || statusCode === 404 || errCode === 'common-group-not-found' || errCode === 'not-found' || errCode === 'forbidden')
        ) {
          session.commonGroupTokens.delete(groupToken)
          session.commonGroupTokenByUid.delete(target.chatSessionUid)
          return okReply({ accepted: false, status: 'removed', data: { status: 'removed' } })
        }
        return errReply('handler_error', error instanceof Error ? error.message : '打开共同群聊失败')
      }
    }
    return errReply('bridge_unsupported', `当前桌面容器不支持宿主动作: ${action || method}`)
  }
  if (method === 'mp.ui.openEvidence') {
    const kind = typeof params.kind === 'string' ? params.kind.trim() : ''
    if (kind === 'chat_session') {
      if (typeof params.conversationRef === 'string' && params.conversationRef.trim() !== '' && host.options.chatArchiveBridge?.openBoundChat) {
        try {
          const res = await host.options.chatArchiveBridge.openBoundChat(params.conversationRef.trim(), input.signal)
          return okReply(res)
        } catch (error) {
          return errReply('handler_error', error instanceof Error ? error.message : String(error))
        }
      }
      return errReply('bridge_unsupported', '当前端暂不支持该证据跳转类型')
    }
    if (!session.grantsConfirmed && session.permissions.length > 0) {
      return errReply('permission_denied', '请先完成小程序权限确认后再打开原文证据')
    }
    const uid = typeof params.uid === 'string' ? params.uid.trim() : ''
    if (!kind || !uid) {
      return errReply('invalid_request', 'openEvidence 需要非空 kind 与 uid')
    }
    if (kind !== 'record') {
      return errReply('bridge_unsupported', `当前端暂不支持该证据跳转类型：${kind}`)
    }
    // Host opens record.app.detail with the user's own session in a native read-only drawer
    // (zero record content returns to the MiniApp), so record:read grants of any range may navigate,
    // while event:read and entity:read strictly enforce range === 'all'.
    const hasRecordEvidenceGrant = session.grantedPermissions.some(
      (g) =>
        g.scope === 'record:read' ||
        (g.scope === 'event:read' && g.range === 'all') ||
        (g.scope === 'entity:read' && g.range === 'all'),
    )
    if (!hasRecordEvidenceGrant) {
      return errReply('permission_denied', '未获得读取快记或实体原文权限（record:read / event:read / entity:read）')
    }
    return {
      ...okReply({ opened: true, kind: 'record', uid }),
      openEvidenceRecordUid: uid,
    }
  }
  if (method === 'mp.ui.openRelationshipDossier') {
    if (!session.grantsConfirmed && session.permissions.length > 0) {
      return errReply('permission_denied', '请先完成小程序权限确认')
    }
    const hasEntityReadAll = session.grantedPermissions.some((g) => g.scope === 'entity:read' && g.range === 'all')
    if (!hasEntityReadAll) {
      return errReply('permission_denied', '未获得 entity:read 权限')
    }
    const entityId = typeof params.entity_id === 'string' ? params.entity_id.trim() : ''
    if (!entityId) {
      return errReply('invalid_request', 'openRelationshipDossier 需要非空 entity_id')
    }
    return okReply({ opened: false, supported: false, reason: 'desktop_use_my_memory', entity_id: entityId })
  }
  if (method.startsWith('mp.local.')) {
    const localRes = handleLocalStoreMethod(host, session, method, params)
    return localRes.ok ? okReply(localRes.data) : errReply(localRes.code, localRes.message)
  }

  if (method.startsWith('mp.cache.')) {
    if (!host.localStorageManager) {
      return errReply('bridge_unsupported', '当前桌面宿主尚未启用独立缓存存储')
    }
    const env = host.runtimeEnvironment ?? 'prod'
    const capturedEpoch = typeof params.epoch === 'number' && Number.isInteger(params.epoch) ? params.epoch : undefined
    const cacheRes = host.localStorageManager.handleCacheMethod(env, session, method, params, capturedEpoch)
    return cacheRes.ok ? okReply(cacheRes.data) : errReply(cacheRes.code, cacheRes.message)
  }

  if (method.startsWith('mp.activity.')) {
    return await handleActivityMethod(host, session, id, method, params, input.visitId, input.signal)
  }

  if (method === 'mp.notification.getPermissionStatus') {
    const declared = session.permissions.some((p) => p.scope === 'notification:send')
    const granted = session.grantsConfirmed && session.grantedPermissions.some((g) => g.scope === 'notification:send' && g.range === 'all')
    return okReply({
      status: granted ? 'granted' : 'denied',
      declared,
      system_push_enabled: true,
    })
  }

  if (method === 'mp.notification.requestPermission') {
    if (!session.grantsConfirmed) {
      return errReply('permission_denied', '请先完成小程序权限确认')
    }
    const declaredPerm = session.permissions.find((p) => p.scope === 'notification:send')
    if (!declaredPerm) {
      return errReply('permission_denied', '该小程序未在 manifest 中声明通知权限（notification:send）')
    }
    const alreadyGranted = session.grantsConfirmed && session.grantedPermissions.some((g) => g.scope === 'notification:send' && g.range === 'all')
    if (alreadyGranted) {
      return okReply({ granted: true, status: 'granted', system_push_enabled: true })
    }
    if (session.notificationPromptDismissedInSession) {
      return okReply({ granted: false, status: 'denied', cooldown: true, system_push_enabled: true })
    }
    const rawReason = typeof params.reason === 'string' ? params.reason.trim().slice(0, 120) : ''
    const reason = rawReason || declaredPerm.reason
    const payloadHash = sha256Hex(Buffer.from(JSON.stringify({ reason }), 'utf8'))
    const token = input.confirmationToken?.trim() ?? ''
    const pending = token ? host.pendingConfirmations.get(token) : undefined
    if (
      !pending ||
      pending.sessionId !== session.sessionId ||
      pending.method !== method ||
      pending.payloadHash !== payloadHash ||
      pending.expiresAt < Date.now()
    ) {
      host.pruneExpiredConfirmations()
      const newToken = randomBytes(16).toString('hex')
      host.pendingConfirmations.set(newToken, {
        token: newToken,
        sessionId: session.sessionId,
        method,
        payloadHash,
        expiresAt: Date.now() + CONFIRMATION_TTL_MS,
      })
      return {
        requiresConfirmation: true,
        confirmation: {
          token: newToken,
          operation: method,
          kind: 'notification_permission',
          title: `允许「${session.name}」发送通知？`,
          summary: `${reason ? `用途：${reason}。` : ''}允许后该小程序可向「通知」对话发送提醒和系统推送（默认每日上限 ${ARKME_MINIAPP_LIMITS.maxDailyNotificationsPerApp} 条），你可随时在小程序权限设置中关闭。`,
          ...(reason ? { reason } : {}),
          itemCount: 1,
          isDestructive: false,
        },
      }
    }
    host.pendingConfirmations.delete(token)
    try {
      const updatedSession = await host.confirmGrants({
        sessionId: session.sessionId,
        toggle: { scope: 'notification:send', enabled: true },
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      })
      return {
        ...okReply({ granted: true, status: 'granted', system_push_enabled: true }),
        session: updatedSession,
      }
    } catch (error) {
      return errReply('upstream_unavailable', error instanceof Error ? error.message : '保存通知权限失败，请重试')
    }
  }

  // Enforce explicit user-confirmed grant before any privileged capability executes
  const requiredScope = METHOD_TO_REQUIRED_SCOPE[method]
  let matchedGrant: DesktopMiniAppGrantInput | undefined
  if (requiredScope) {
    matchedGrant = session.grantedPermissions.find((g) => g.scope === requiredScope)
    if (!session.grantsConfirmed || !matchedGrant) {
      return errReply('permission_denied', `用户未授予 ${requiredScope} 权限`)
    }
    if (isDesktopAllOnlyGrantScope(requiredScope) && matchedGrant.range !== 'all') {
      return errReply('permission_denied', `${requiredScope} 仅支持 range="all" 授权范围`)
    }
    if (method.startsWith('mp.data.stats.') && matchedGrant.range !== 'all') {
      return errReply('permission_denied', `${method} 需要授予 record:read 的全部（不含私密）范围（range="all"）`)
    }
    if (method === 'mp.data.calendar.buckets' && matchedGrant.range !== 'all' && matchedGrant.range !== 'topics') {
      return errReply('permission_denied', 'mp.data.calendar.buckets 需要授予 record:read 的全部或指定主题范围')
    }
    if (isDesktopTeamRangeGrantScope(requiredScope)) {
      const validTeamRange = matchedGrant.range === 'all' || (
        matchedGrant.range === 'selected_teams' &&
        Array.isArray(matchedGrant.allowed_team_ids) &&
        matchedGrant.allowed_team_ids.length > 0
      )
      if (!validTeamRange) {
        return errReply('permission_denied', `${requiredScope} 权限授权范围无效`)
      }
    }
    if (method === 'mp.data.calendar.heat' || method === 'mp.data.calendar.firstRecord') {
      if (matchedGrant.range !== 'all') {
        return errReply('permission_denied', `${method} 仅允许 record:read 的 range="all" 授权`)
      }
    }
    if (method === 'mp.data.calendar.dayRecords' || method === 'mp.data.location.query') {
      const validCalDayRange = matchedGrant.range === 'all' || (
        matchedGrant.range === 'topics' &&
        Array.isArray(matchedGrant.allowed_topic_uids) &&
        matchedGrant.allowed_topic_uids.length > 0
      )
      if (!validCalDayRange) {
        return errReply('permission_denied', `${method} 仅允许 record:read 的 range="all" 或有效 topics 授权`)
      }
    }
  }

  if (method.startsWith('mp.data.event.') || method.startsWith('mp.data.entity.')) {
    if (envelope.params !== undefined && envelope.params !== null && (typeof envelope.params !== 'object' || Array.isArray(envelope.params))) {
      return errReply('invalid_request', `${method} 参数必须为 JSON 对象`)
    }
    const validationError = validateEventBridgeParams(method, params)
    if (validationError) {
      return errReply('invalid_request', validationError)
    }
  }

  if (
    method === 'mp.data.dingtalkArchive.bindQuery' ||
    method === 'mp.data.dingtalkArchive.bindMutate' ||
    method === 'mp.data.dingtalkArchive.boundQuery' ||
    method === 'mp.data.dingtalkArchive.boundMutate'
  ) {
    if (!isPlainObject(envelope.params)) {
      return errReply('invalid_request', 'mp.data.dingtalkArchive.* 参数必须为普通 JSON 对象')
    }
    const validationError = validateTeamAgentBridgeParams(method, params)
    if (validationError) {
      return errReply('invalid_request', validationError)
    }
    const allowedByMethod: Record<string, Set<string>> = {
      'mp.data.dingtalkArchive.bindQuery': new Set(['bind-candidates']),
      'mp.data.dingtalkArchive.bindMutate': new Set(['bind-confirm', 'bind-sync', 'bind-upgrade', 'bind-unbind', 'bind-dismiss']),
      'mp.data.dingtalkArchive.boundQuery': new Set(['status', 'list-by-session', 'list-by-speaker', 'messages', 'download']),
      'mp.data.dingtalkArchive.boundMutate': new Set(['peer-action']),
    }
    const action = (params.action as string).trim()
    if (!allowedByMethod[method]?.has(action)) {
      return errReply('permission_denied', `${method} 不允许执行动作 ${action}`)
    }
  }

  if (method.startsWith('mp.data.teamAgent.')) {
    if (!isPlainObject(envelope.params)) {
      return errReply('invalid_request', 'mp.data.teamAgent.* 参数必须为普通 JSON 对象')
    }
    const validationError = validateTeamAgentBridgeParams(method, params)
    if (validationError) {
      return errReply('invalid_request', validationError)
    }
    if (matchedGrant?.range === 'selected_teams') {
      const action = (params.action as string).trim()
      if (action === 'invites/accept') {
        return errReply('permission_denied', '指定团队授权模式下不支持 invites/accept')
      }
      if (action !== 'teams/list') {
        const teamId = extractStrictPositiveTeamId(
          isPlainObject(params.payload) ? params.payload : undefined,
        )
        if (!teamId || !matchedGrant.allowed_team_ids?.includes(teamId)) {
          return errReply('permission_denied', '当前团队未在已授权团队范围内')
        }
      }
    }
  }

  if (method.startsWith('mp.data.teamIntake.')) {
    if (!isPlainObject(envelope.params)) {
      return errReply('invalid_request', 'mp.data.teamIntake.* 参数必须为普通 JSON 对象')
    }
    const validationError = validateTeamAgentBridgeParams(method, params)
    if (validationError) {
      return errReply('invalid_request', validationError)
    }
    let readGrant: DesktopMiniAppGrantInput | undefined
    if (method === 'mp.data.teamIntake.mutate' || method === 'mp.data.teamIntake.manage') {
      readGrant = session.grantedPermissions.find((g) => g.scope === 'team_intake:read')
      const validReadRange = readGrant !== undefined && (
        readGrant.range === 'all' ||
        (readGrant.range === 'selected_teams' && Array.isArray(readGrant.allowed_team_ids) && readGrant.allowed_team_ids.length > 0)
      )
      if (!validReadRange) {
        return errReply('permission_denied', `${requiredScope} 需要同时授予有效的 team_intake:read 权限`)
      }
    }
    const action = (params.action as string).trim()
    const checkSelected = matchedGrant?.range === 'selected_teams' || readGrant?.range === 'selected_teams'
    if (checkSelected) {
      if (!(method === 'mp.data.teamIntake.query' && action === 'teams/list')) {
        const teamId = extractStrictPositiveTeamId(
          isPlainObject(params.payload) ? params.payload : undefined,
        )
        const allowedByPrimary = matchedGrant?.range !== 'selected_teams' || Boolean(teamId && matchedGrant.allowed_team_ids?.includes(teamId))
        const allowedByRead = readGrant?.range !== 'selected_teams' || Boolean(teamId && readGrant.allowed_team_ids?.includes(teamId))
        if (!teamId || !allowedByPrimary || !allowedByRead) {
          return errReply('permission_denied', '当前团队未在已授权团队范围内')
        }
      }
    }
  }

  if (method.startsWith('mp.data.contacts.')) {
    if (session.trustTier !== 'system' || session.systemSlug !== 'contacts') {
      return errReply('permission_denied', '仅官方系统联系人小程序可调用 mp.data.contacts.*')
    }
    if (!isPlainObject(envelope.params)) {
      return errReply('invalid_request', 'mp.data.contacts.* 参数必须为普通 JSON 对象')
    }
    const action = typeof params.action === 'string' ? params.action.trim() : ''
    if (!action || action.length > 96) {
      return errReply('invalid_request', 'mp.data.contacts.* 需要有效的 action 字符串')
    }
    if (params.payload !== undefined && !isPlainObject(params.payload)) {
      return errReply('invalid_request', 'mp.data.contacts.* 的 payload 必须为普通 JSON 对象')
    }
  }

  if (method.startsWith('mp.data.mail.')) {
    if (session.trustTier !== 'system' || session.systemSlug !== 'mail') {
      return errReply('permission_denied', '仅官方即我邮箱系统小程序可调用 mp.data.mail.*')
    }
    if (!isPlainObject(envelope.params)) {
      return errReply('invalid_request', 'mp.data.mail.* 参数必须为普通 JSON 对象')
    }
    const action = typeof params.action === 'string' ? params.action.trim() : ''
    if (!action || action.length > 96) {
      return errReply('invalid_request', 'mp.data.mail.* 需要有效的 action 字符串')
    }
    if (params.payload !== undefined && !isPlainObject(params.payload)) {
      return errReply('invalid_request', 'mp.data.mail.* 的 payload 必须为普通 JSON 对象')
    }
  }

  if (
    method === 'mp.data.dingtalkArchive.query' ||
    method === 'mp.data.dingtalkArchive.manage' ||
    method.startsWith('mp.data.wechatImport.')
  ) {
    if (!isPlainObject(envelope.params)) {
      return errReply('invalid_request', `${method} 参数必须为普通 JSON 对象`)
    }
    const action = typeof params.action === 'string' ? params.action.trim() : ''
    if (action === '') {
      return errReply('invalid_request', `${method} 必须提供非空 action`)
    }
    const actionParams = isPlainObject(params.params) ? params.params : {}
    const isDing = method.startsWith('mp.data.dingtalkArchive.')
    const hasWechat = session.grantedPermissions.some((g) => g.scope === 'wechat_import:read' || g.scope === 'wechat_import:manage')
    const hasDing = session.grantedPermissions.some((g) => g.scope === 'dingtalk_archive:read' || g.scope === 'dingtalk_archive:manage')
    if (hasWechat && hasDing) {
      return errReply('permission_denied', 'wechat_import:* 与 dingtalk_archive:* 权限不可混用')
    }
    if (isDing && session.privacyTier !== 'strict_isolated') {
      return errReply('permission_denied', 'dingtalk_archive:* 仅允许 privacy_tier="strict_isolated" 小程序调用')
    }
    if (method === 'mp.data.dingtalkArchive.manage' && !session.grantedPermissions.some((g) => g.scope === 'dingtalk_archive:read')) {
      return errReply('permission_denied', 'dingtalk_archive:manage 需要同时授予 dingtalk_archive:read 权限')
    }
    if (method === 'mp.data.wechatImport.manage' && !session.grantedPermissions.some((g) => g.scope === 'wechat_import:read')) {
      return errReply('permission_denied', 'wechat_import:manage 需要同时授予 wechat_import:read 权限')
    }
    if (!host.options.chatArchiveBridge) {
      return errReply('bridge_unsupported', '当前桌面宿主未启用聊天记录导入桥接服务')
    }
    const opId = METHOD_TO_OPERATION_ID[method]!
    if (MINIAPP_ID_RE.test(session.extensionId)) {
      const authRes = await host.options.extensionPost<{ allowed?: boolean; code?: string }>(
        '/api/v1/extensions/runtime/authorize',
        {
          installation_id: session.installationId,
          extension_id: session.extensionId,
          version: session.version,
          web_sha256: session.webSha256,
          operation_id: opId,
          request_id: `dsh_${randomBytes(12).toString('hex')}`,
        },
        input.signal,
      )
      if (authRes?.allowed !== true) {
        return errReply(authRes?.code || 'permission_denied', '服务端授权校验未通过')
      }
    }
    const registerMediaRef = (opaqueRef: string, filename?: string): string | undefined => {
      const clean = opaqueRef.trim()
      if (clean === '') return undefined
      const existingToken = session.archiveMediaRefToToken.get(clean)
      if (existingToken) {
        const existingEntry = session.archiveMediaRefs.get(existingToken)
        if (existingEntry) {
          // Refresh LRU recency so reused handles are never evicted by new entries in the same batch.
          session.archiveMediaRefs.delete(existingToken)
          session.archiveMediaRefs.set(existingToken, existingEntry)
          return `./_media/${existingToken}`
        }
        session.archiveMediaRefToToken.delete(clean)
      }
      const token = `archive_${randomBytes(16).toString('hex')}`
      if (session.archiveMediaRefs.size >= 512) {
        const oldest = session.archiveMediaRefs.keys().next().value
        if (oldest !== undefined) {
          const old = session.archiveMediaRefs.get(oldest)
          session.archiveMediaRefs.delete(oldest)
          if (old) session.archiveMediaRefToToken.delete(old.opaqueRef)
        }
      }
      session.archiveMediaRefs.set(token, { opaqueRef: clean, ...(filename ? { filename } : {}) })
      session.archiveMediaRefToToken.set(clean, token)
      return `./_media/${token}`
    }
    try {
      if (method === 'mp.data.dingtalkArchive.query') {
        return okReply(await host.options.chatArchiveBridge.queryDingtalkArchive(action, actionParams, registerMediaRef, input.signal))
      }
      if (method === 'mp.data.dingtalkArchive.manage') {
        return okReply(await host.options.chatArchiveBridge.manageDingtalkArchive(action, actionParams, input.signal))
      }
      if (method === 'mp.data.wechatImport.query') {
        return okReply(await host.options.chatArchiveBridge.queryWechatImport(action, actionParams, registerMediaRef, input.signal))
      }
      return okReply(await host.options.chatArchiveBridge.manageWechatImport(action, actionParams, input.signal))
    } catch (error) {
      return errReply('handler_error', error instanceof Error ? error.message : String(error))
    }
  }

  if (method.startsWith('mp.systemHardware.')) {
    // Fail-closed per-call security gate: ONLY cryptographically verified trust_tier="system",
    // systemSlug="hardware-devices", confirmed granted scope "system:hardware.devices", and active matching user.
    if (session.trustTier !== 'system' || session.systemSlug !== 'hardware-devices') {
      return errReply('permission_denied', 'mp.systemHardware.* 仅对官方签名的「我的设备」系统小程序开放')
    }
    const grantedScopes = session.grantsConfirmed ? session.grantedPermissions : []
    if (!grantedScopes.some((g) => g.scope === 'system:hardware.devices')) {
      return errReply('permission_denied', '缺少已确认的 system:hardware.devices 权限')
    }
    if (!host.options.systemHardwareBridge) {
      return errReply('bridge_unsupported', '当前桌面宿主未启用个人硬件设备桥接服务')
    }
    const activeUserId = await host.options.currentUserId().catch(() => undefined)
    if (!activeUserId || (session.userId !== undefined && session.userId > 0 && activeUserId !== session.userId)) {
      return errReply('account_changed', '账号状态已变化，请关闭后重新打开')
    }
    const hwBridge = host.options.systemHardwareBridge
    try {
      if (method === 'mp.systemHardware.getCapabilities') {
        return okReply(await hwBridge.getCapabilities(activeUserId))
      }
      if (method === 'mp.systemHardware.getSnapshot') {
        const snap = await hwBridge.getSnapshot(
          {
            refresh: params.refresh !== false,
            probeUsb: params.probe_usb === true,
            ...(typeof params.case_id === 'string' && params.case_id.trim() ? { caseId: params.case_id.trim() } : {}),
            expectedUserId: activeUserId,
          },
          input.signal,
        )
        return okReply(snap)
      }
      if (method === 'mp.systemHardware.invoke') {
        const action = typeof params.action === 'string' ? params.action.trim() : ''
        const actionPayload = params.payload && typeof params.payload === 'object' && !Array.isArray(params.payload)
          ? (params.payload as Record<string, unknown>)
          : {}
        const opId = typeof params.op_id === 'string' ? params.op_id.trim() : undefined
        const outcome = await hwBridge.invoke(
          {
            action,
            payload: actionPayload,
            ...(opId ? { opId } : {}),
            expectedUserId: activeUserId,
          },
          input.signal,
        )
        return {
          ...okReply(outcome.data),
          ...(outcome.hardwareNativeFlow ? { hardwareNativeFlow: outcome.hardwareNativeFlow } : {}),
        }
      }
      return errReply('bridge_unsupported', `不支持的硬件桥方法：${method}`)
    } catch (error) {
      const errCode = typeof (error as { code?: unknown })?.code === 'string'
        ? String((error as { code: string }).code)
        : 'handler_error'
      return errReply(errCode, error instanceof Error ? error.message : String(error))
    }
  }

  if (method.startsWith('mp.systemAccount.')) {
    // Fail-closed per-call security gate: ONLY cryptographically verified trust_tier="system" MiniApps
    // with an active matching user session and granted system:account.devices scope may invoke mp.systemAccount.*.
    if (session.trustTier !== 'system') {
      return errReply('permission_denied', 'mp.systemAccount.* 仅对官方签名的系统小程序开放')
    }
    if (!host.options.systemAccountBridge) {
      return errReply('bridge_unsupported', '当前桌面宿主未启用账号设备安全桥接服务')
    }
    const activeUserId = await host.options.currentUserId().catch(() => undefined)
    if (!activeUserId || (session.userId !== undefined && session.userId > 0 && activeUserId !== session.userId)) {
      return errReply('account_changed', '账号状态已变化，请关闭后重新打开')
    }
    const sysBridge = host.options.systemAccountBridge
    const toBridgeErr = (error: unknown): DesktopMiniAppBridgeCallResult => {
      if (error instanceof SystemAccountBridgeError) {
        return errReply(error.code, error.message)
      }
      const errCode = typeof (error as { code?: unknown })?.code === 'string'
        ? String((error as { code: string }).code)
        : 'handler_error'
      return errReply(errCode, error instanceof Error ? error.message : String(error))
    }

    if (method === 'mp.systemAccount.openFileTransfer') {
      return { ...okReply({ ok: true }), openFileTransfer: true }
    }
    if (method === 'mp.systemAccount.getSnapshot') {
      try {
        return okReply(await sysBridge.getSnapshot({ forceRefresh: params.force_refresh === true, expectedUserId: activeUserId }, input.signal))
      } catch (error) {
        return toBridgeErr(error)
      }
    }
    if (method === 'mp.systemAccount.setDesktopMute') {
      try {
        const desktopClientId = typeof params.desktop_client_id === 'number' ? Math.trunc(params.desktop_client_id) : 0
        return okReply(await sysBridge.setDesktopMute({ desktopClientId, enabled: params.enabled === true, expectedUserId: activeUserId }, input.signal))
      } catch (error) {
        return toBridgeErr(error)
      }
    }
    if (method === 'mp.systemAccount.listAccessAudit') {
      try {
        return okReply(
          await sysBridge.listAccessAudit(
            {
              ...(typeof params.days === 'number' ? { days: params.days } : {}),
              ...(typeof params.client_id === 'number' ? { clientId: params.client_id } : {}),
              ...(typeof params.category === 'string' ? { category: params.category } : {}),
              ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
              expectedUserId: activeUserId,
            },
            input.signal,
          ),
        )
      } catch (error) {
        return toBridgeErr(error)
      }
    }
    if (method === 'mp.systemAccount.listEvents') {
      try {
        return okReply(
          await sysBridge.listEvents(
            {
              ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
              expectedUserId: activeUserId,
            },
            input.signal,
          ),
        )
      } catch (error) {
        return toBridgeErr(error)
      }
    }
    if (method === 'mp.systemAccount.listTrusted') {
      try {
        return okReply(await sysBridge.listTrusted({ expectedUserId: activeUserId }, input.signal))
      } catch (error) {
        return toBridgeErr(error)
      }
    }

    // All mutating systemAccount methods enforce host-side authoritative target resolution
    // and unforgeable single-use native confirmation tokens bound to session, user, method & canonical params.
    const canonicalParamsHash = sha256Hex(Buffer.from(stableCanonicalJson(params), 'utf8'))
    const token = input.confirmationToken?.trim() ?? ''
    const pending = token ? host.pendingConfirmations.get(token) : undefined
    if (
      !pending ||
      pending.sessionId !== session.sessionId ||
      pending.userId !== activeUserId ||
      pending.method !== method ||
      pending.payloadHash !== canonicalParamsHash ||
      pending.expiresAt < Date.now() ||
      !pending.preparedAction
    ) {
      if (pending && (pending.sessionId !== session.sessionId || pending.userId !== activeUserId || pending.method !== method || pending.payloadHash !== canonicalParamsHash)) {
        host.pendingConfirmations.delete(token)
      }
      try {
        let prepared: SystemAccountPreparedAction
        switch (method) {
          case 'mp.systemAccount.controlDesktop':
            prepared = await sysBridge.prepareControlDesktop(
              {
                instanceId: typeof params.instance_id === 'string' ? params.instance_id : '',
                kind: (typeof params.kind === 'string' ? params.kind : '') as 'lock' | 'unlock' | 'logout',
                ...(typeof params.device_name === 'string' ? { deviceName: params.device_name } : {}),
                expectedUserId: activeUserId,
              },
              input.signal,
            )
            break
          case 'mp.systemAccount.logoutDevice':
            prepared = await sysBridge.prepareLogoutDevice(
              {
                clientId: typeof params.client_id === 'number' ? Math.trunc(params.client_id) : 0,
                ...(typeof params.device_name === 'string' ? { deviceName: params.device_name } : {}),
                expectedUserId: activeUserId,
              },
              input.signal,
            )
            break
          case 'mp.systemAccount.logoutDevicesBatch':
            prepared = await sysBridge.prepareLogoutDevicesBatch(
              {
                clientIds: params.client_ids,
                ...(typeof params.device_name === 'string' ? { deviceName: params.device_name } : {}),
                expectedUserId: activeUserId,
              },
              input.signal,
            )
            break
          case 'mp.systemAccount.forgetDevice':
            prepared = await sysBridge.prepareForgetDevice(
              {
                clientId: typeof params.client_id === 'number' ? Math.trunc(params.client_id) : 0,
                ...(typeof params.device_name === 'string' ? { deviceName: params.device_name } : {}),
                expectedUserId: activeUserId,
              },
              input.signal,
            )
            break
          case 'mp.systemAccount.forgetDevicesBatch':
            prepared = await sysBridge.prepareForgetDevicesBatch(
              {
                clientIds: params.client_ids,
                ...(typeof params.device_name === 'string' ? { deviceName: params.device_name } : {}),
                expectedUserId: activeUserId,
              },
              input.signal,
            )
            break
          case 'mp.systemAccount.revokeExternalCredential':
            prepared = await sysBridge.prepareRevokeExternalCredential(
              {
                kind: typeof params.kind === 'string' ? params.kind : '',
                credentialId: typeof params.credential_id === 'string' ? params.credential_id : '',
                ...(typeof params.name === 'string' ? { name: params.name } : {}),
                expectedUserId: activeUserId,
              },
              input.signal,
            )
            break
          default:
            return errReply('method_not_found', `Unknown systemAccount method: ${method}`)
        }
        host.pruneExpiredConfirmations()
        const newToken = randomBytes(16).toString('hex')
        host.pendingConfirmations.set(newToken, {
          token: newToken,
          sessionId: session.sessionId,
          userId: activeUserId,
          method,
          payloadHash: canonicalParamsHash,
          expiresAt: Date.now() + CONFIRMATION_TTL_MS,
          preparedAction: prepared,
        })
        return {
          requiresConfirmation: true,
          confirmation: {
            token: newToken,
            operation: method,
            kind: 'high_risk',
            title: prepared.title,
            summary: prepared.summary,
            itemCount: prepared.itemCount,
            isDestructive: prepared.isDestructive,
          },
        }
      } catch (error) {
        return toBridgeErr(error)
      }
    }

    host.pendingConfirmations.delete(token)
    const prepared = pending.preparedAction
    try {
      let result: Record<string, unknown>
      switch (prepared.kind) {
        case 'controlDesktop':
          result = await sysBridge.executeControlDesktop(prepared, token, activeUserId, input.signal)
          break
        case 'logoutDevice':
          result = await sysBridge.executeLogoutDevice(prepared, token, activeUserId, input.signal)
          break
        case 'logoutDevicesBatch':
          result = await sysBridge.executeLogoutDevicesBatch(prepared, token, activeUserId, input.signal)
          break
        case 'forgetDevice':
          result = await sysBridge.executeForgetDevice(prepared, token, activeUserId, input.signal)
          break
        case 'forgetDevicesBatch':
          result = await sysBridge.executeForgetDevicesBatch(prepared, token, activeUserId, input.signal)
          break
        case 'revokeExternalCredential':
          result = await sysBridge.executeRevokeExternalCredential(prepared, token, activeUserId, input.signal)
          break
      }
      return { ...okReply(result), refreshSurfaces: true }
    } catch (error) {
      return toBridgeErr(error)
    }
  }

  if (method.startsWith('mp.teamCollection.')) {
    if (!isPlainObject(envelope.params)) {
      return errReply('invalid_request', 'mp.teamCollection.* 参数必须为普通 JSON 对象')
    }
    const teamId = extractStrictPositiveTeamId(params)
    if (!teamId) {
      return errReply('invalid_request', 'mp.teamCollection.* 需要合法正整数 team_id')
    }
    if (matchedGrant?.range === 'selected_teams' && !matchedGrant.allowed_team_ids?.includes(teamId)) {
      return errReply('permission_denied', '当前团队未在 storage:team 已授权团队范围内')
    }
    try {
      return okReply(await handleTeamCollectionMethod(host, session, method, teamId, params, input.signal))
    } catch (error) {
      const mapped = mapTeamCollectionError(error)
      return errReply(mapped.code, mapped.message, mapped.meta)
    }
  }

  // Enforce unforgeable native confirmation for delete & >5 batch mutations
  const highRisk = highRiskConfirmationInfo(method, params, session.name)
  if (highRisk) {
    const payloadHash = sha256Hex(Buffer.from(JSON.stringify(params), 'utf8'))
    const token = input.confirmationToken?.trim() ?? ''
    const pending = token ? host.pendingConfirmations.get(token) : undefined
    if (
      !pending ||
      pending.sessionId !== session.sessionId ||
      pending.method !== method ||
      pending.payloadHash !== payloadHash ||
      pending.expiresAt < Date.now()
    ) {
      host.pruneExpiredConfirmations()
      const newToken = randomBytes(16).toString('hex')
      host.pendingConfirmations.set(newToken, {
        token: newToken,
        sessionId: session.sessionId,
        method,
        payloadHash,
        expiresAt: Date.now() + CONFIRMATION_TTL_MS,
      })
      return {
        requiresConfirmation: true,
        confirmation: {
          token: newToken,
          operation: method,
          ...highRisk,
        },
      }
    }
    // Single-use token consumed
    host.pendingConfirmations.delete(token)
  }

  if (method.startsWith('mp.storage.')) {
    try {
      return okReply(await handleStorageMethod(host, session, method, params, input.signal))
    } catch (error) {
      return errReply('upstream_unavailable', error instanceof Error ? error.message : String(error))
    }
  }

  if (method.startsWith('mp.collection.')) {
    try {
      return okReply(await handleCollectionMethod(host, session, method, params, input.signal))
    } catch (error) {
      return errReply('upstream_unavailable', error instanceof Error ? error.message : String(error))
    }
  }

  const unsupportedMediaMessage = DESKTOP_UNSUPPORTED_MEDIA_MESSAGES[method]
  if (unsupportedMediaMessage) {
    return errReply('bridge_unsupported', unsupportedMediaMessage, {
      platform: 'desktop-preview',
      reason: 'unsupported_on_desktop',
      requires_mobile_ios: true,
    })
  }

  const operationId = METHOD_TO_OPERATION_ID[method]
  if (operationId) {
    if (method === 'mp.data.tag.listSuppressed' && matchedGrant && matchedGrant.range !== 'all') {
      return errReply('permission_denied', '查询已消除标签需要 record:read 的 all 授权范围')
    }
    let boundConversationFenceActive = false
    if ((method.startsWith('mp.data.chat.') || method === 'mp.data.tag.conversationMessages') && session.conversationContext) {
      const convCtx = session.conversationContext
      boundConversationFenceActive = true
      if (convCtx.kind === 'quick_note') {
        if (method !== 'mp.data.chat.stats') {
          return errReply(
            'permission_denied',
            method.startsWith('mp.data.tag.')
              ? '快记上下文不支持读取聊天标签消息'
              : '快记日历上下文仅支持读取当前日历统计',
          )
        }
        const rawRequestedChatUid = typeof params.chat_session_uid === 'string' ? params.chat_session_uid.trim() : ''
        if (rawRequestedChatUid !== '') {
          return errReply('permission_denied', '快记日历上下文禁止指定其他会话 ID')
        }
        if (Array.isArray(params.chat_session_uids) && params.chat_session_uids.length > 0) {
          return errReply('permission_denied', '快记日历上下文禁止指定其他会话 ID')
        }
        if (!host.options.loadBoundConversationStats) {
          return errReply('bridge_unsupported', '当前桌面宿主暂不支持快记日历统计桥接')
        }
      } else {
        if (matchedGrant) {
          if (
            (matchedGrant.range === 'direct_only' && convCtx.kind !== 'direct') ||
            (matchedGrant.range === 'group_only' && convCtx.kind !== 'group') ||
            (matchedGrant.range === 'selected_chats' && (!convCtx.chatSessionUid || !(matchedGrant.allowed_chat_session_uids ?? []).includes(convCtx.chatSessionUid)))
          ) {
            return errReply('permission_denied', '当前对话不在已授权的 chat:read 范围内')
          }
        }
        if (
          method === 'mp.data.chat.listConversations' ||
          method === 'mp.data.chat.queryConversations' ||
          method === 'mp.data.chat.resolveConversations' ||
          method === 'mp.data.chat.listMessageSources'
        ) {
          return errReply('permission_denied', '当前对话侧边栏禁止枚举其他对话')
        }
        const rawRequestedChatUid = typeof params.chat_session_uid === 'string' ? params.chat_session_uid.trim() : ''
        if (rawRequestedChatUid !== '' && rawRequestedChatUid !== convCtx.chatSessionUid) {
          return errReply('permission_denied', '当前对话侧边栏仅允许读取已绑定会话的数据')
        }
        if (Array.isArray(params.chat_session_uids)) {
          const invalidOther = params.chat_session_uids.some(
            (u) => typeof u === 'string' && u.trim() !== '' && u.trim() !== convCtx.chatSessionUid,
          )
          if (invalidOther) {
            return errReply('permission_denied', '当前对话侧边栏仅允许读取已绑定会话的数据')
          }
        }
      }
    }
    const baseNormalizedParams = method === 'mp.notification.schedule.upsert'
      ? withDefaultScheduleTimezone(params)
      : method.startsWith('mp.data.teamAgent.') || method.startsWith('mp.data.teamIntake.') || method.startsWith('mp.data.contacts.') || method.startsWith('mp.data.mail.') || method.startsWith('mp.data.dingtalkArchive.')
        ? {
            action: (params.action as string).trim(),
            ...(params.payload === undefined ? {} : { payload: params.payload }),
          }
        : method === 'mp.data.entity.home.page'
          ? { ...params, section: 'entities' }
          : method === 'mp.data.entity.delete'
            ? {
                entity_id: (params.entity_id as string).trim(),
                ...(params.block_future === true ? { block_future: true } : {}),
              }
            : method === 'mp.data.entity.cleanup.applyReversible'
              ? {
                  buckets: params.buckets,
                  ...(typeof params.job_id === 'string' && params.job_id.trim() !== '' ? { job_id: params.job_id.trim() } : {}),
                }
              : method === 'mp.data.entity.cleanup.mergeDuplicates'
                ? {
                    merge_groups: params.merge_groups,
                    confirm_irreversible_merge: true,
                    ...(typeof params.job_id === 'string' && params.job_id.trim() !== '' ? { job_id: params.job_id.trim() } : {}),
                  }
                : params
    const normalizedParams = (() => {
      if (!boundConversationFenceActive || !session.conversationContext) {
        return baseNormalizedParams
      }
      const boundUid = session.conversationContext.chatSessionUid
      if (method === 'mp.data.chat.queryMessages' || method === 'mp.data.chat.searchMessages') {
        const next = { ...baseNormalizedParams }
        delete next.chat_session_uid
        next.chat_session_uids = [boundUid]
        return next
      }
      return { ...baseNormalizedParams, chat_session_uid: boundUid }
    })()
    if (
      method === 'mp.data.chat.stats' &&
      boundConversationFenceActive &&
      session.conversationContext &&
      host.options.loadBoundConversationStats
    ) {
      const rawTz = typeof params.timezone === 'string' && params.timezone.trim() !== ''
        ? params.timezone.trim()
        : (typeof params.time_zone === 'string' && params.time_zone.trim() !== ''
          ? params.time_zone.trim()
          : (session.conversationContext.timezone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'))
      const rawTzOffset = typeof params.tz_offset_millis === 'number' && Number.isFinite(params.tz_offset_millis)
        ? Math.trunc(params.tz_offset_millis)
        : -(new Date().getTimezoneOffset() * 60_000)
      const hasRawStart = params.start_date !== undefined && params.start_date !== null && params.start_date !== ''
      const hasRawEnd = params.end_date !== undefined && params.end_date !== null && params.end_date !== ''
      let startDate: string | undefined
      let endDate: string | undefined
      if (hasRawStart) {
        if (typeof params.start_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(params.start_date.trim())) {
          return errReply('invalid_request', 'start_date 格式无效，须为 YYYY-MM-DD')
        }
        startDate = params.start_date.trim()
      }
      if (hasRawEnd) {
        if (typeof params.end_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(params.end_date.trim())) {
          return errReply('invalid_request', 'end_date 格式无效，须为 YYYY-MM-DD')
        }
        endDate = params.end_date.trim()
      }
      if ((startDate && !endDate) || (!startDate && endDate) || (startDate && endDate && startDate > endDate)) {
        return errReply('invalid_request', '日期范围参数无效')
      }
      try {
        const statsResult = await host.options.loadBoundConversationStats(
          {
            conversationContext: { ...session.conversationContext },
            timezone: rawTz,
            timezoneOffsetMillis: rawTzOffset,
            ...(startDate ? { startDate } : {}),
            ...(endDate ? { endDate } : {}),
          },
          input.signal,
        )
        return okReply({
          session_kind: statsResult.session_kind,
          message_count: statsResult.message_count,
          active_days: statsResult.active_days,
          mutual_active_days: statsResult.mutual_active_days,
          daily_data: statsResult.daily_data.map((d) => ({ date: d.date, count: d.count })),
        })
      } catch (err) {
        return errReply(
          'upstream_unavailable',
          err instanceof Error ? err.message : '加载对话统计失败',
        )
      }
    }
    if (!MINIAPP_ID_RE.test(session.extensionId)) {
      if (method.startsWith('mp.notification.')) {
        return handleLocalNotificationMethod(session, id, method, normalizedParams)
      }
      return errReply(
        'not_published_yet',
        '当前为未上架本地目录预览，请先调用 arkme_miniapp_publish 私有上架后再联调真实云端数据接口',
      )
    }
    const invokeOnce = async () => await host.options.runtimeInvoke(
      {
        installation_id: session.installationId,
        extension_id: session.extensionId,
        version: session.version,
        web_sha256: session.webSha256,
        operation_id: operationId,
        input: normalizedParams,
        request_id: `dsh_${randomBytes(12).toString('hex')}`,
      },
      input.signal,
    )
    const writeSeqBefore = typeof host.getSystemCloudGrantWriteSeq === 'function'
      ? host.getSystemCloudGrantWriteSeq(session.installationId, session.version, session.webSha256)
      : undefined
    let invokeRes = await invokeOnce()
    // Self-heal verified system cloud MiniApps (mail/contacts) once if server-side grant drifted or
    // was missing for this installation_id (RuntimeAuthorize HTTP 403 -> permission_denied).
    // Only retries when cloud grant sync actually wrote an updated/missing grant (or a sibling
    // concurrent request just healed it after `writeSeqBefore`), never on genuine business 403s.
    if (
      !invokeRes.ok &&
      invokeRes.code === 'permission_denied' &&
      session.trustTier === 'system' &&
      (session.systemSlug === 'mail' || session.systemSlug === 'contacts') &&
      typeof host.resyncVerifiedSystemCloudGrants === 'function'
    ) {
      const wroteCloudGrant = await host.resyncVerifiedSystemCloudGrants(session, writeSeqBefore, input.signal).catch(() => false)
      if (wroteCloudGrant) {
        invokeRes = await invokeOnce()
      }
    }
    if (invokeRes.ok) {
      if (
        method === 'mp.data.teamAgent.query' ||
        method === 'mp.data.teamIntake.query' ||
        method === 'mp.data.contacts.query' ||
        method === 'mp.data.mail.query' ||
        method === 'mp.data.entity.home.page' ||
        method === 'mp.data.entity.detail.get' ||
        method === 'mp.data.entity.records.list'
      ) {
        const proxiedResult = await proxyTeamAgentResponseAvatars(host, session, invokeRes.result, input.signal)
        return okReply(proxiedResult)
      }
      if (boundConversationFenceActive) {
        const stripBoundIds = (value: unknown): unknown => {
          if (Array.isArray(value)) return value.map(stripBoundIds)
          if (value && typeof value === 'object') {
            const out: Record<string, unknown> = {}
            for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
              if (k === 'chat_session_uid' || k === 'session_uid') continue
              out[k] = stripBoundIds(v)
            }
            return out
          }
          return value
        }
        return okReply(stripBoundIds(invokeRes.result))
      }
      return okReply(invokeRes.result)
    }
    return errReply(
      invokeRes.code,
      invokeRes.message,
      invokeRes.retry_after_ms === undefined ? {} : { retry_after_ms: invokeRes.retry_after_ms },
    )
  }

  if (method === 'mp.room.getContext') {
    return okReply({ in_room: false, room_id: '', access_mode: '' })
  }
  if (method.startsWith('mp.room.')) {
    return errReply('bridge_unsupported', '一期多人联机房间暂仅支持在即我 iOS 客户端内使用，桌面预览模式仅支持单机与大厅预览')
  }
  if (method === 'mp.conversation.getContext') {
    const convCtx = session.conversationContext
    if (convCtx && (convCtx.kind === 'direct' || convCtx.kind === 'group' || convCtx.kind === 'quick_note' || convCtx.kind === 'team_channel')) {
      const title = convCtx.title ?? convCtx.titleHint ?? ''
      return okReply({
        mounted_in_conversation: true,
        space_id: '',
        conversation_kind: convCtx.kind,
        conversation_title: title,
        title_hint: title,
        host: 'desktop',
        presentation_state: 'sidebar',
        ...(convCtx.teamSide ? { viewer_side: convCtx.teamSide } : {}),
        ...(convCtx.readingDate && host.hasBoundConversationChatRead(session) ? { reading_date: convCtx.readingDate } : {}),
      })
    }
    return okReply({ mounted_in_conversation: false, space_id: '', conversation_kind: '', title_hint: '' })
  }
  if (method === 'mp.conversation.getMountSettings') {
    if (!session.grantsConfirmed && session.permissions.length > 0) {
      return errReply('permission_denied', '请先完成小程序权限确认')
    }
    if (!host.authoritativeGrantsForSession(session).some((g) => g.scope === 'conversation:mount')) {
      return errReply('permission_denied', '未授予 conversation:mount 权限')
    }
    try {
      const raw = await host.options.extensionPost<Record<string, unknown>>(
        '/api/v1/miniapps/conversation-mounts/get',
        { extension_id: session.extensionId },
        input.signal,
      )
      return okReply(raw)
    } catch (error) {
      return errReply('handler_error', error instanceof Error ? error.message : '读取对话挂载设置失败')
    }
  }
  if (method === 'mp.conversation.listCommonGroups') {
    return await handleConversationListCommonGroups(host, session, id, params, input.signal)
  }
  if (method.startsWith('mp.conversation.')) {
    return errReply('bridge_unsupported', '当前桌面容器暂不支持该对话桥接能力')
  }

  return errReply('method_not_found', `Desktop preview does not support bridge method: ${method}`)
}
