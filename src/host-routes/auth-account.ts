import { projectProviderCapabilities } from '../platform-runtime-factory.js'
import { type HostRouteContext, type HostRouteTable, backgroundSoundExpectedUserIdParam, backgroundSoundPreferenceEnabledParam, billingIdentifierParam, billingPaymentMethodParam, billingUuidParam, captchaParam, fileExpectedUserIdParam, modelHubPayload, numberParam, recordExportOptions, requireOpenApiMcpController, requireUpdateManager, requiredBooleanParam, stringParam } from './types.js'
import { exportSelection } from '../services/record-export-range-service.js'
import type { RealtimeDictationRequest } from '../realtime-dictation-contract.js'
import type { ArkmeCapabilityUpdate } from '../capabilities.js'
import { objectValue } from '../services/service.js'
import { ArkmePluginError } from '../arkme-service.js'
import { ARKME_RUNTIME_INSTANCE_ID } from '../runtime-instance.js'
import { createDesktopSystemAccountBridge } from '../miniapps/system-account-host-bridge.js'

export const authAccountHostRoutes: HostRouteTable = {
  'app.migration.status': (ctx) => {
const { migrationManager } = ctx
if (!migrationManager) throw new ArkmePluginError('migration-unavailable', '迁移下载暂不可用', false, 503)
  return migrationManager.status()
  },
  'app.migration.check': (ctx) => {
const { params, migrationManager } = ctx
if (!migrationManager) throw new ArkmePluginError('migration-unavailable', '迁移下载暂不可用', false, 503)
  return migrationManager.check(params.manual === true)
  },
  'app.migration.download': (ctx) => {
const { migrationManager } = ctx
if (!migrationManager) throw new ArkmePluginError('migration-unavailable', '迁移下载暂不可用', false, 503)
  return migrationManager.download()
  },
  'app.migration.cancel': (ctx) => {
const { params, migrationManager } = ctx
if (!migrationManager) throw new ArkmePluginError('migration-unavailable', '迁移下载暂不可用', false, 503)
  return migrationManager.cancel(stringParam(params, 'jobId'))
  },
  'app.migration.install': (ctx) => {
const { params, migrationManager } = ctx
if (!migrationManager) throw new ArkmePluginError('migration-unavailable', '迁移下载暂不可用', false, 503)
  return migrationManager.install(stringParam(params, 'jobId'))
  },
  'app.migration.reveal': (ctx) => {
const { params, migrationManager } = ctx
if (!migrationManager) throw new ArkmePluginError('migration-unavailable', '迁移下载暂不可用', false, 503)
  return migrationManager.reveal(stringParam(params, 'jobId'))
  },
  'app.migration.dismiss': (ctx) => {
const { migrationManager } = ctx
if (!migrationManager) throw new ArkmePluginError('migration-unavailable', '迁移下载暂不可用', false, 503)
  return migrationManager.dismiss()
  },
  'provider.capabilities': (ctx) => {
const { service, teamService, accountSessions, localRecorder } = ctx
return projectProviderCapabilities(service.providerCapabilities(), {
    externalAiGrants: true,
    accountSessions: Boolean(accountSessions),
    localRecorders: Boolean(localRecorder),
    teamService: teamService !== undefined,
  })
  },
  'provider.instance': (ctx) => {
return { instanceId: ARKME_RUNTIME_INSTANCE_ID }
  },
  'provider.state': async (ctx) => {
const { service } = ctx
return await service.providerState()
  },
  'plugin.update.status': async (ctx) => {
const { updateManager } = ctx
return await requireUpdateManager(updateManager).status()
  },
  'plugin.update.check': async (ctx) => {
const { updateManager } = ctx
return await requireUpdateManager(updateManager).check({ manual: true })
  },
  'plugin.update.install': async (ctx) => {
const { updateManager } = ctx
return await requireUpdateManager(updateManager).install()
  },
  'plugin.update.install-status': async (ctx) => {
const { updateManager } = ctx
return await requireUpdateManager(updateManager).installStatus()
  },
  'plugin.update.acknowledge': async (ctx) => {
const { params, updateManager } = ctx
const snoozeHours = numberParam(params, 'snoozeHours', 24)
      if (snoozeHours < 0 || snoozeHours > 24) {
        throw new ArkmePluginError('plugin-update-snooze-invalid', '稍后提醒时间无效', false)
      }
      return await requireUpdateManager(updateManager).acknowledge(snoozeHours)
  },
  'account.devices': (ctx) => {
const { service, params, requestSignal } = ctx
return service.loginDevices(params as unknown as import('../login-devices-contract.js').LoginDeviceRequest, requestSignal)
  },
  'account.devices.summary': async (ctx) => {
const { service, params, requestSignal } = ctx
const accountScope = stringParam(params, 'accountScope').trim()
      const expectedUserId = accountScope.includes(':') ? Number(accountScope.split(':')[1]) : undefined
      const bridge = createDesktopSystemAccountBridge(service)
      const summary = await bridge.getSummary(
        typeof expectedUserId === 'number' && Number.isSafeInteger(expectedUserId) && expectedUserId > 0 ? expectedUserId : undefined,
        requestSignal,
      )
      return {
        ...(accountScope !== '' ? { accountScope } : {}),
        ...summary,
      }
  },
  'device.lock.status': async (ctx) => {
const { service } = ctx
return await service.deviceLockStatus()
  },
  'device.lock.lock': async (ctx) => {
const { service } = ctx
return await service.lockDevice()
  },
  'device.lock.unlock': async (ctx) => {
const { service } = ctx
return await service.requestDeviceUnlock()
  },
  'dictation.realtime': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.realtimeDictationCommand(objectValue(params.request) as unknown as RealtimeDictationRequest, requestSignal)
  },
  'dictation.transcribe': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.transcribeDictation({ expectedUserId: numberParam(params, 'expectedUserId', 0), segmentId: stringParam(params, 'segmentId'), pcm: stringParam(params, 'pcm') }, requestSignal)
  },
  'auth.status': async (ctx) => {
const { service } = ctx
return { ...(await service.authStatus()), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
  },
  'auth.config': (ctx) => {
const { service } = ctx
return service.clientConfig()
  },
  'auth.begin': async (ctx) => {
const { service } = ctx
return { ...(await service.beginWechatLogin()), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
  },
  'auth.poll': async (ctx) => {
const { service, params } = ctx
return { ...(await service.pollWechatLogin(stringParam(params, 'attemptId'))), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
  },
  'auth.app.begin': async (ctx) => {
const { service } = ctx
return { ...(await service.beginJiwoLogin()), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
  },
  'auth.app.poll': async (ctx) => {
const { service, params } = ctx
return { ...(await service.pollJiwoLogin(stringParam(params, 'attemptId'))), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
  },
  'auth.app.cancel': async (ctx) => {
const { service, params } = ctx
return await service.cancelJiwoLogin(stringParam(params, 'attemptId'))
  },
  'auth.test.login': async (ctx) => {
const { service, params } = ctx
return { ...(await service.testLogin(numberParam(params, 'userId', 0))), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
  },
  'auth.password.login': async (ctx) => {
const { service, params, requestSignal } = ctx
return { ...(await service.loginByPassword(stringParam(params, 'account'), stringParam(params, 'password'), requestSignal)), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
  },
  'auth.email.send': async (ctx) => {
const { service, params } = ctx
return await service.sendEmailBindCode(numberParam(params, 'expectedUserId', 0), stringParam(params, 'email'))
  },
  'auth.email.bind': async (ctx) => {
const { service, params } = ctx
return await service.bindEmail(numberParam(params, 'expectedUserId', 0), stringParam(params, 'email'), stringParam(params, 'code'))
  },
  'auth.phone.send': async (ctx) => {
const { service, params } = ctx
return await service.sendPhoneCode(
      stringParam(params, 'phone'),
      captchaParam(params),
    )
  },
  'auth.phone.unbind.check': async (ctx) => {
const { service, params } = ctx
return await service.checkPhoneUnbindEligibility(numberParam(params, 'expectedUserId', 0))
  },
  'auth.phone.unbind.send': async (ctx) => {
const { service, params } = ctx
return await service.sendPhoneUnbindCode(captchaParam(params))
  },
  'auth.phone.unbind': async (ctx) => {
const { service, params } = ctx
return { ...(await service.unbindPhone(stringParam(params, 'code'))), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
  },
  'auth.phone.verify': async (ctx) => {
const { service, params } = ctx
return { ...(await service.verifyPhoneCode(
      stringParam(params, 'phone'),
      stringParam(params, 'code'),
    )), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
  },
  'auth.cancellation.preview': async (ctx) => {
const { service, params } = ctx
return await service.previewCancellation(numberParam(params, 'expectedUserId', 0))
  },
  'auth.cancellation.submit': async (ctx) => {
const { service, params } = ctx
return { ...(await service.submitCancellation(numberParam(params, 'expectedUserId', 0), stringParam(params, 'expectedMode'))), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
  },
  'auth.cancellation.login.resolve': async (ctx) => {
const { service, params } = ctx
return { ...(await service.resolveCancellationLogin(requiredBooleanParam(params, 'continueLogin'))), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
  },
  'auth.logout': async (ctx) => {
const { service } = ctx
return { ...(await service.logout()), providerInstanceId: ARKME_RUNTIME_INSTANCE_ID }
  },
  'auth.logout.feedback': (ctx) => {
const { service } = ctx
return service.logoutFailureFeedback()
  },
  'external-ai.grants.list': async (ctx) => {
const { service, params, requestSignal, antigravityRemoteController } = ctx
const expectedAccountScope = stringParam(params, 'expectedAccountScope')
      const after = params.after === undefined ? '' : stringParam(params, 'after')
      const oauthOnly = params.oauthOnly === true
      const [page, antigravityRemoteStatus] = await Promise.all([
        service.listExternalAiGrants(
          expectedAccountScope,
          after,
          requestSignal,
          oauthOnly ? { oauthOnly: true } : undefined,
        ),
        !after && !oauthOnly && antigravityRemoteController
          ? antigravityRemoteController
            .status(
              expectedAccountScope,
              requestSignal ? AbortSignal.any([requestSignal, AbortSignal.timeout(1_000)]) : AbortSignal.timeout(1_000),
            )
            .catch(() => undefined)
          : Promise.resolve(undefined),
      ])
      return antigravityRemoteStatus !== undefined ? { ...page, antigravityRemoteStatus } : page
  },
  'external-ai.grants.revoke': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.revokeExternalAiGrant(stringParam(params, 'expectedAccountScope'), stringParam(params, 'id'), requestSignal)
  },
  'external-ai.oauth.request': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.getExternalAiPendingOAuthRequest(stringParam(params, 'expectedAccountScope'), stringParam(params, 'id'), requestSignal)
  },
  'external-ai.oauth.decide': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.decideExternalAiOAuth(stringParam(params, 'expectedAccountScope'), stringParam(params, 'id'), requiredBooleanParam(params, 'approve'), stringParam(params, 'scope'), stringParam(params, 'expectedCallbackPrefix'), requestSignal)
  },
  'external-ai.local-client.connect': async (ctx) => {
const { service, params, requestSignal } = ctx
const target = stringParam(params, 'target')
      if (target !== 'claude-code' && target !== 'antigravity' && target !== 'today') {
        throw new ArkmePluginError('external-ai-invalid-target', '不支持的本机外部 AI 客户端', false, 400)
      }
      return await service.connectExternalAiLocalClient(stringParam(params, 'expectedAccountScope'), target, requestSignal)
  },
  'external-ai.antigravity-remote.status': async (ctx) => {
const { params, requestSignal, antigravityRemoteController } = ctx
if (!antigravityRemoteController) {
        throw new ArkmePluginError('external-ai-unavailable', '当前宿主未启用本机 Antigravity 远程开工桥接', false, 503)
      }
      return await antigravityRemoteController.status(stringParam(params, 'expectedAccountScope'), requestSignal)
  },
  'external-ai.antigravity-remote.enable': async (ctx) => {
const { params, requestSignal, antigravityRemoteController } = ctx
if (!antigravityRemoteController) {
        throw new ArkmePluginError('external-ai-unavailable', '当前宿主未启用本机 Antigravity 远程开工桥接', false, 503)
      }
      return await antigravityRemoteController.enable(stringParam(params, 'expectedAccountScope'), requestSignal)
  },
  'external-ai.antigravity-remote.disable': async (ctx) => {
const { params, requestSignal, antigravityRemoteController } = ctx
if (!antigravityRemoteController) {
        throw new ArkmePluginError('external-ai-unavailable', '当前宿主未启用本机 Antigravity 远程开工桥接', false, 503)
      }
      return await antigravityRemoteController.disable(stringParam(params, 'expectedAccountScope'), requestSignal)
  },
  'external-ai.antigravity-remote.test-dispatch': async (ctx) => {
const { params, requestSignal, antigravityRemoteController } = ctx
if (!antigravityRemoteController) {
        throw new ArkmePluginError('external-ai-unavailable', '当前宿主未启用本机 Antigravity 远程开工桥接', false, 503)
      }
      return await antigravityRemoteController.testDispatch(
        stringParam(params, 'expectedAccountScope'),
        typeof params.prompt === 'string' ? params.prompt : undefined,
        requestSignal,
      )
  },
  'openapi.mcp.status': (ctx) => {
const { openApiMcpController } = ctx
return requireOpenApiMcpController(openApiMcpController).status()
  },
  'openapi.mcp.retry': async (ctx) => {
const { openApiMcpController } = ctx
return await requireOpenApiMcpController(openApiMcpController).retry()
  },
  'billing.quota': async (ctx) => {
const { service } = ctx
return await service.billingQuota()
  },
  'models.account.query': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.accountModels(stringParam(params,'expectedAccountScope'),requestSignal)
  },
  'models.account.save': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.saveAccountModel(stringParam(params,'expectedAccountScope'),params.input as import('../account-models.js').AccountModelSave,requestSignal)
  },
  'models.account.disable': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.disableAccountModel(stringParam(params,'expectedAccountScope'),numberParam(params,'revision',Number.NaN),stringParam(params,'uid'),params.disabled===true,requestSignal)
  },
  'models.preferences.save': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.accountModelPreferences(stringParam(params,'expectedAccountScope'),numberParam(params,'revision',Number.NaN),params.preferences as import('../account-models.js').AccountModelPreferences,requestSignal)
  },
  'models.usage.query': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.accountModelUsage(stringParam(params,'expectedAccountScope'),params.query as import('../account-models.js').ModelUsageQuery,requestSignal)
  },
  'models.connector.enroll': async (ctx) => {
const { service, params } = ctx
return await service.enrollModelConnector(stringParam(params,'expectedAccountScope'))
  },
  'models.directory': async (ctx) => {
const { service, params, requestSignal } = ctx
return params.officialOnly === true
      ? await service.modelDirectory(stringParam(params, 'expectedAccountScope'), requestSignal, true)
      : await service.modelDirectory(stringParam(params, 'expectedAccountScope'), requestSignal)
  },
  'models.hub.catalog': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.modelHubCatalog(
      typeof params.expectedAccountScope === 'string' && params.expectedAccountScope !== '' ? params.expectedAccountScope : undefined,
      requestSignal,
    )
  },
  'models.hub.platform.save': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.saveModelHubPlatform(
      stringParam(params, 'expectedAccountScope'),
      modelHubPayload<import('../model-hub.js').ModelHubPlatformSaveRequest>(params),
      requestSignal,
    )
  },
  'models.hub.platform.test': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.testModelHubPlatform(
      stringParam(params, 'expectedAccountScope'),
      modelHubPayload<import('../model-hub.js').ModelHubPlatformTestRequest>(params),
      requestSignal,
    )
  },
  'models.hub.platform.identifyKey': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.identifyModelHubKey(
      stringParam(params, 'expectedAccountScope'),
      modelHubPayload<import('../model-hub.js').ModelHubIdentifyKeyRequest>(params),
      requestSignal,
    )
  },
  'models.hub.platform.delete': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.deleteModelHubPlatform(
      stringParam(params, 'expectedAccountScope'),
      modelHubPayload<import('../model-hub.js').ModelHubPlatformDeleteRequest>(params),
      requestSignal,
    )
  },
  'models.hub.custom.save': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.saveModelHubCustomModel(
      stringParam(params, 'expectedAccountScope'),
      modelHubPayload<import('../model-hub.js').ModelHubCustomModelSaveRequest>(params),
      requestSignal,
    )
  },
  'models.hub.custom.delete': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.deleteModelHubCustomModel(
      stringParam(params, 'expectedAccountScope'),
      modelHubPayload<import('../model-hub.js').ModelHubCustomModelDeleteRequest>(params),
      requestSignal,
    )
  },
  'models.hub.preferences.save': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.saveModelHubPreferences(
      stringParam(params, 'expectedAccountScope'),
      modelHubPayload<import('../model-hub.js').ModelHubPreferencesSaveRequest>(params),
      requestSignal,
    )
  },
  'models.hub.migration.apply': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.applyModelHubMigration(
      stringParam(params, 'expectedAccountScope'),
      modelHubPayload<import('../model-hub.js').ModelHubMigrationApplyRequest>(params),
      requestSignal,
    )
  },
  'models.hub.media.execute': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.executeModelHubMedia(
      typeof params.expectedAccountScope === 'string' && params.expectedAccountScope !== '' ? params.expectedAccountScope : undefined,
      modelHubPayload<import('../model-hub.js').ModelHubMediaExecuteRequest>(params),
      requestSignal,
    )
  },
  'models.hub.media.jobs': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.queryModelHubMediaJobs(
      typeof params.expectedAccountScope === 'string' && params.expectedAccountScope !== '' ? params.expectedAccountScope : undefined,
      modelHubPayload<import('../model-hub.js').ModelHubMediaJobsQueryRequest>(params),
      requestSignal,
    )
  },
  'models.hub.media.cancel': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.cancelModelHubMediaJob(
      typeof params.expectedAccountScope === 'string' && params.expectedAccountScope !== '' ? params.expectedAccountScope : undefined,
      modelHubPayload<import('../model-hub.js').ModelHubMediaJobCancelRequest>(params),
      requestSignal,
    )
  },
  'models.hub.arkoCapabilities': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.modelHubArkoCapabilities(
      typeof params.expectedAccountScope === 'string' && params.expectedAccountScope !== '' ? params.expectedAccountScope : undefined,
      requestSignal,
    )
  },
  'billing.products': async (ctx) => {
const { service } = ctx
return await service.billingProducts()
  },
  'membership.current': async (ctx) => {
const { service, params } = ctx
return await service.membershipCurrent(numberParam(params, 'expectedUserId', Number.NaN))
  },
  'membership.catalog': async (ctx) => {
const { service, params } = ctx
return await service.membershipCatalog(numberParam(params, 'expectedUserId', Number.NaN))
  },
  'account.capabilities.query': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.automaticCapabilities(stringParam(params, 'expectedAccountScope'), requestSignal)
  },
  'account.capabilities.update': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.updateAutomaticCapability({ key: params.key, enabled: params.enabled, expectedVersion: params.expectedVersion, billingConsent: params.billingConsent } as ArkmeCapabilityUpdate, stringParam(params, 'expectedAccountScope'), requestSignal)
  },
  'account.points.query': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.aiPointsAccount(stringParam(params, 'expectedAccountScope'), requestSignal)
  },
  'account.points.statistics': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.aiPointsStatistics({ fromDate: stringParam(params, 'fromDate'), untilDate: stringParam(params, 'untilDate'), timezone: stringParam(params, 'timezone') as 'Asia/Shanghai', grain: stringParam(params, 'grain') as 'day' | 'week' | 'month' }, stringParam(params, 'expectedAccountScope'), requestSignal)
  },
  'account.points.consumption.range': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.aiPointsConsumptionRange({ fromDate: stringParam(params, 'fromDate'), untilDate: stringParam(params, 'untilDate'), timezone: stringParam(params, 'timezone') as 'Asia/Shanghai', ...(params.businessCodes === undefined ? {} : { businessCodes: params.businessCodes as string[] }), ...(params.beforeId === undefined ? {} : { beforeId: stringParam(params, 'beforeId') }), ...(params.settledBefore === undefined ? {} : { settledBefore: numberParam(params, 'settledBefore', Number.NaN) }), ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', Number.NaN) }) }, stringParam(params, 'expectedAccountScope'), requestSignal)
  },
  'account.points.consumption': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.aiPointsConsumption({ month: stringParam(params, 'month'), ...(typeof params.beforeId === 'string' && params.beforeId ? { beforeId: params.beforeId } : {}), ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', Number.NaN) }) }, stringParam(params, 'expectedAccountScope'), requestSignal)
  },
  'account.usage.tokens': async (ctx) => {
const { service, params } = ctx
return await service.accountTokenUsage(stringParam(params, 'expectedAccountScope'))
  },
  'account.usage.storage': async (ctx) => {
const { service, params } = ctx
return await service.accountStorageUsage(stringParam(params, 'expectedAccountScope'))
  },
  'account.usage.voice': async (ctx) => {
const { service, params } = ctx
return await service.accountVoiceUsage(stringParam(params, 'expectedAccountScope'))
  },
  'account.usage.recording': async (ctx) => {
const { service, params, requestSignal } = ctx
const month = stringParam(params, 'month').trim()
      return await service.accountRecordingUsage(
        stringParam(params, 'expectedAccountScope'), month === '' ? undefined : month, requestSignal,
      )
  },
  'account.usage.token.summary': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.accountTokenUsageSummary(stringParam(params, 'expectedAccountScope'), {
      monthKey: stringParam(params, 'monthKey'), timezone: stringParam(params, 'timezone'),
    }, requestSignal)
  },
  'account.usage.token.operations': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.accountTokenUsageOperations(stringParam(params, 'expectedAccountScope'), {
      monthKey: stringParam(params, 'monthKey'), timezone: stringParam(params, 'timezone'), cursor: stringParam(params, 'cursor'),
    }, requestSignal)
  },
  'account.usage.token.calls': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.accountTokenUsageCalls(stringParam(params, 'expectedAccountScope'), {
      monthKey: stringParam(params, 'monthKey'), timezone: stringParam(params, 'timezone'), cursor: stringParam(params, 'cursor'),
      operationUid: stringParam(params, 'operationUid'), bizCode: numberParam(params, 'bizCode', -1),
    }, requestSignal)
  },
  'data.deleted': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.dataDeletedRecords(stringParam(params, 'expectedAccountScope'), requestSignal)
  },
  'data.export.directory.pick': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.dataExportDirectoryPick(stringParam(params,'expectedAccountScope'),requestSignal)
  },
  'data.export.directory.open': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.dataExportDirectoryOpen(stringParam(params,'expectedAccountScope'),stringParam(params,'destinationRef'),requestSignal)
  },
  'data.export': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.dataExport(recordExportOptions(params), requestSignal)
  },
  'data.export.preflight': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.dataExportPreflight(stringParam(params, 'expectedAccountScope'), requestSignal)
  },
  'data.export.range.preview': async (ctx) => {
const { service, params, requestSignal } = ctx
if (![1, 2].includes(params.orderKind as number)) throw new ArkmePluginError('record-export-range-invalid', '记录顺序无效', false, 400)
      for (const key of ['directory', 'refresh']) if (params[key] !== undefined && typeof params[key] !== 'boolean') throw new ArkmePluginError('record-export-range-invalid', '导出预览参数无效', false, 400)
      return await service.dataExportRangePreview(stringParam(params, 'expectedAccountScope'), exportSelection(params.selection), params.orderKind as 1 | 2, requestSignal, typeof params.destinationRef==='string'?params.destinationRef:undefined, { directory: params.directory === true, ...(typeof params.refresh === 'boolean' ? { refresh: params.refresh } : {}) })
  },
  'data.export.saved': async (ctx) => {
const { service, params, requestSignal } = ctx
if (params.confirmed !== true) throw new ArkmePluginError('record-export-confirmation-required', '请确认已保存这份备份', false, 400)
      return await service.dataExportSaved(stringParam(params, 'expectedAccountScope'), stringParam(params, 'confirmationRef'), requestSignal)
  },
  'data.recover': async (ctx) => {
const { service, params } = ctx
return await service.dataRecoverRecord(stringParam(params, 'expectedAccountScope'), stringParam(params, 'recordUid'), numberParam(params, 'version', 0))
  },
  'billing.order.create': async (ctx) => {
const { service, params } = ctx
return await service.createBillingOrder({
      productId: billingIdentifierParam(params, 'productId', 'billing-product-id-invalid', '购买套餐无效'),
      paymentMethod: billingPaymentMethodParam(params),
      clientRequestId: billingUuidParam(
        params, 'clientRequestId', 'billing-client-request-id-invalid', '支付请求标识无效',
      ),
    })
  },
  'billing.order.status': async (ctx) => {
const { service, params } = ctx
return await service.billingOrderStatus(billingUuidParam(
      params, 'orderId', 'billing-order-id-invalid', '支付订单标识无效',
    ))
  },
  'beans.wallet.query': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.beansWallet(
      stringParam(params, 'expectedAccountScope'),
      requestSignal,
    )
  },
  'beans.ledger.query': async (ctx) => {
const { service, params, requestSignal } = ctx
if (params.entryType !== undefined && typeof params.entryType !== 'string') {
        throw new ArkmePluginError('beans-query-invalid', '账单查询参数无效', false, 400)
      }
      return await service.beansLedger(
        {
          ...(typeof params.entryType === 'string' && params.entryType !== '' ? { entryType: params.entryType as import('../jiwo-beans.js').ArkmeBeansLedgerEntryType } : {}),
          ...(params.beforeId === undefined ? {} : { beforeId: numberParam(params, 'beforeId', Number.NaN) }),
          ...(params.limit === undefined ? {} : { limit: numberParam(params, 'limit', Number.NaN) }),
        },
        stringParam(params, 'expectedAccountScope'),
        requestSignal,
      )
  },
  'beans.topup.products': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.beansTopupProducts(
      stringParam(params, 'expectedAccountScope'),
      requestSignal,
    )
  },
  'beans.topup.create': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.createBeansTopupOrder(
      {
        productCode: billingIdentifierParam(params, 'productCode', 'beans-product-invalid', '充值档位无效'),
        paymentMethod: billingPaymentMethodParam(params, 'beans-payment-method-invalid'),
        clientRequestId: billingUuidParam(params, 'clientRequestId', 'beans-client-request-id-invalid', '支付请求标识无效'),
      },
      stringParam(params, 'expectedAccountScope'),
      requestSignal,
    )
  },
  'beans.topup.status': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.beansTopupOrderStatus(
      billingUuidParam(params, 'orderId', 'beans-order-id-invalid', '支付订单标识无效'),
      stringParam(params, 'expectedAccountScope'),
      requestSignal,
    )
  },
  'beans.aiPoints.products': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.beansAiPointsProducts(
      stringParam(params, 'expectedAccountScope'),
      requestSignal,
    )
  },
  'beans.aiPoints.purchase': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.purchaseAiPointsWithBeans(
      {
        productCode: billingIdentifierParam(params, 'productCode', 'beans-product-invalid', '积分套餐无效'),
        clientRequestId: billingUuidParam(params, 'clientRequestId', 'beans-client-request-id-invalid', '兑换请求标识无效'),
      },
      stringParam(params, 'expectedAccountScope'),
      requestSignal,
    )
  },
  'beans.aiPoints.status': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.beansSpendOrderStatus(
      billingUuidParam(params, 'orderId', 'beans-order-id-invalid', '兑换订单标识无效'),
      stringParam(params, 'expectedAccountScope'),
      requestSignal,
    )
  },
  'user.profile': async (ctx) => {
const { service } = ctx
return await service.cachedProfile()
  },
  'user.profile.refresh': async (ctx) => {
const { service } = ctx
return await service.refreshProfile()
  },
  'user.profile.update': async (ctx) => {
const { service, params, requestSignal } = ctx
const field = stringParam(params, 'field')
      if (field !== 'nickname' && field !== 'avatar') throw new ArkmePluginError('profile-field-invalid', '资料字段无效', false)
      return await service.updateProfile({ field, value: stringParam(params, 'value'), expectedAccountScope: stringParam(params, 'expectedAccountScope') }, requestSignal)
  },
  'account.invitation.get': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.invitationRewards(stringParam(params, 'expectedAccountScope'), requestSignal)
  },
  'settings.background-sound.get': async (ctx) => {
const { service, requestSignal } = ctx
return await service.backgroundSoundPreference(requestSignal)
  },
  'settings.background-sound.update': async (ctx) => {
const { service, params, requestSignal } = ctx
return await service.updateBackgroundSoundPreference(
      backgroundSoundPreferenceEnabledParam(params),
      requestSignal,
      backgroundSoundExpectedUserIdParam(params),
    )
  },
  'user.arkme-id.check': async (ctx) => {
const { service, params } = ctx
return await service.checkArkmeIdAvailability(stringParam(params, 'arkmeId'))
  },
  'user.arkme-id.set': async (ctx) => {
const { service, params } = ctx
return await service.setArkmeIdOnce(stringParam(params, 'arkmeId'))
  },
  'dsh-beta-community.entry-state': async (ctx) => {
const { service } = ctx
return await service.dshBetaCommunityEntryState()
  },
  'dsh-beta-community.join': async (ctx) => {
const { service } = ctx
return await service.joinDSHBetaCommunity()
  },
  'user.card': async (ctx) => {
const { service, params } = ctx
return await service.userCard(numberParam(params, 'userId', 0))
  },
  'desktop.screenshot.capability': async (ctx) => {
const { service } = ctx
return await service.screenshotCapability()
  },
  'desktop.screenshot.capture': async (ctx) => {
const { service, params, requestSignal } = ctx
const expectedUserId = fileExpectedUserIdParam(params)
      if (expectedUserId === undefined) throw new ArkmePluginError('screenshot-account-required', '请先登录后再截屏', false, 400)
      return await service.captureScreenshot(expectedUserId, requestSignal)
  },
  'game.request': (ctx) => {
const { service, params } = ctx
return service.gameRequest(String(params.action ?? ''), (params.body ?? {}) as Record<string, unknown>, String(params.account ?? ''))
  },
}
