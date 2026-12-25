import { ArkmeClientError, ArkmeSdkCore, expectedUserIdParam, sdkScopedAccountSignal } from '../core.js'
import type { ArkmeSubscribeOptions } from '../core.js'
import type { LoginDeviceRequest, LoginDeviceResult } from '../../login-devices-contract.js'
import type { ArkmeDeviceLockSnapshot } from '../../device-lock-contract.js'
import type { ArkmeCapabilitySettings, ArkmeCapabilityUpdate } from '../../capabilities.js'
import type { ArkmeOfficialNotification, ArkmeOfficialNotificationPage, ArkmeOfficialNotificationRead, ArkmeOfficialNotificationSummary } from '../../official-notification-contract.js'
import type { ArkmeMiniAppNotificationPage, ArkmeMiniAppNotificationReadInput, ArkmeMiniAppNotificationReadResult, ArkmeMiniAppNotificationRule, ArkmeMiniAppNotificationRuleDeleteInput, ArkmeMiniAppNotificationRulesResult, ArkmeMiniAppNotificationRuleToggleInput, ArkmeMiniAppNotificationSummary } from '../../miniapp-notification-contract.js'
import type { ArkmeSelfRole, ArkmeSelfRoleSnapshot, ArkmeAuthSnapshot, ArkmeBackgroundSoundPreference, ArkmeCaptchaResult, ArkmeIdAvailabilitySnapshot, ArkmeIdMutationResult, ArkmeProviderState, ArkmeUserProfileSnapshot, ArkmeUserBanRecord, ArkmeUserBanSnapshot } from '../../types.js'
import type { ArkmeAiPointsAccount, ArkmeAiPointsPage, ArkmeAiPointsQuery } from '../../ai-points.js'
import type { ArkmeAiPointsStatistics, ArkmeAiPointsStatisticsQuery, ArkmeAiPointsRangePage, ArkmeAiPointsRangeQuery } from '../../ai-points-statistics.js'
import type { ArkmeBeansAiPointsProductList, ArkmeBeansLedgerPage, ArkmeBeansLedgerQuery, ArkmeBeansPurchaseAiPointsInput, ArkmeBeansPurchaseAiPointsResult, ArkmeBeansSpendOrder, ArkmeBeansTopupCreateInput, ArkmeBeansTopupOrder, ArkmeBeansTopupProductList, ArkmeBeansWallet } from '../../jiwo-beans.js'
import type { ArkmeDirectMessageAdmission } from '../../direct-message-admission.js'
import type { OpenApiMcpStatus } from '../../openapi-mcp/types.js'

async function requirePointsStatistics(sdk: ArkmeSdkCore, signal?:AbortSignal){if((await sdk.capabilities(signal)).features.aiPointsStatisticsV1!==true)throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持积分统计，请升级',retryable:false})}

async function requireJiwoBeans(sdk: ArkmeSdkCore, expectedAccountScope: string, signal?: AbortSignal): Promise<void> {
  if (typeof expectedAccountScope !== 'string' || expectedAccountScope.trim() === '') {
    throw new ArkmeClientError({ code: 'beans-account-changed', message: '账号标识无效，请重新读取即我豆余额', retryable: false })
  }
  if ((await sdk.capabilities(signal)).features.jiwoBeansV1 !== true) {
    throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持即我豆，请升级', retryable: false })
  }
}

async function requireSelfRoles(sdk: ArkmeSdkCore, signal?: AbortSignal): Promise<void> {
  if ((await sdk.capabilities(signal)).features.selfRoles !== true) throw new Error('当前 Arkme Provider 不支持跨端角色，请升级')
}

/** Official notification queries never acknowledge user reading. */
async function requireOfficialNotifications(sdk: ArkmeSdkCore, signal?: AbortSignal): Promise<void> {
  if ((await sdk.capabilities(signal)).features.officialNotificationsV1 !== true) throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持官方通知',retryable:false})
}

/** MiniApp notification queries never acknowledge user reading. */
async function requireMiniAppNotifications(sdk: ArkmeSdkCore, signal?: AbortSignal): Promise<void> {
  if ((await sdk.capabilities(signal)).features.miniAppNotificationsV1 !== true) {
    throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持小程序通知', retryable: false })
  }
}

export class AuthAccountSdkDomain extends ArkmeSdkCore {
  async automaticCapabilities(expectedAccountScope: string, signal?: AbortSignal): Promise<ArkmeCapabilitySettings> {
    if ((await this.capabilities(signal)).features.automaticCapabilitiesV1 !== true) throw new Error('当前 Provider 不支持自动 AI 设置')
    return this.call('account.capabilities.query', { expectedAccountScope }, signal)
  }

  /** Enable only after a human explicitly accepts ongoing actual-usage charges. */
  async updateAutomaticCapability(expectedAccountScope: string, input: ArkmeCapabilityUpdate, signal?: AbortSignal): Promise<ArkmeCapabilitySettings> {
    if ((await this.capabilities(signal)).features.automaticCapabilitiesV1 !== true) throw new Error('当前 Provider 不支持自动 AI 设置')
    return this.call('account.capabilities.update', { expectedAccountScope, ...input }, signal)
  }

  async aiPointsAccount(expectedAccountScope: string, signal?: AbortSignal): Promise<ArkmeAiPointsAccount> {
    if ((await this.capabilities(signal)).features.aiPoints !== true) throw new Error('当前 Provider 不支持 AI 积分')
    return this.call('account.points.query', { expectedAccountScope }, signal)
  }

  async aiPointsConsumption(expectedAccountScope: string, query: ArkmeAiPointsQuery, signal?: AbortSignal): Promise<ArkmeAiPointsPage> {
    if ((await this.capabilities(signal)).features.aiPoints !== true) throw new Error('当前 Provider 不支持 AI 积分')
    return this.call('account.points.consumption', { expectedAccountScope, ...query }, signal)
  }

  async aiPointsStatistics(expectedAccountScope: string, query: ArkmeAiPointsStatisticsQuery, signal?: AbortSignal): Promise<ArkmeAiPointsStatistics> {
    signal=sdkScopedAccountSignal(this, signal);await requirePointsStatistics(this, signal); return this.call('account.points.statistics', { expectedAccountScope, ...query }, signal)
  }

  async aiPointsConsumptionRange(expectedAccountScope: string, query: ArkmeAiPointsRangeQuery, signal?: AbortSignal): Promise<ArkmeAiPointsRangePage> {
    signal=sdkScopedAccountSignal(this, signal);await requirePointsStatistics(this, signal); return this.call('account.points.consumption.range', { expectedAccountScope, ...query }, signal)
  }

  async beansWallet(expectedAccountScope: string, signal?: AbortSignal): Promise<ArkmeBeansWallet> {
    signal = sdkScopedAccountSignal(this, signal)
    await requireJiwoBeans(this, expectedAccountScope, signal)
    return this.call('beans.wallet.query', { expectedAccountScope }, signal)
  }

  async beansLedger(expectedAccountScope: string, query: ArkmeBeansLedgerQuery = {}, signal?: AbortSignal): Promise<ArkmeBeansLedgerPage> {
    signal = sdkScopedAccountSignal(this, signal)
    await requireJiwoBeans(this, expectedAccountScope, signal)
    return this.call('beans.ledger.query', { expectedAccountScope, ...query }, signal)
  }

  async beansTopupProducts(expectedAccountScope: string, signal?: AbortSignal): Promise<ArkmeBeansTopupProductList> {
    signal = sdkScopedAccountSignal(this, signal)
    await requireJiwoBeans(this, expectedAccountScope, signal)
    return this.call('beans.topup.products', { expectedAccountScope }, signal)
  }

  async createBeansTopupOrder(expectedAccountScope: string, input: ArkmeBeansTopupCreateInput, signal?: AbortSignal): Promise<ArkmeBeansTopupOrder> {
    signal = sdkScopedAccountSignal(this, signal)
    await requireJiwoBeans(this, expectedAccountScope, signal)
    return this.call('beans.topup.create', { expectedAccountScope, ...input }, signal)
  }

  async beansTopupOrderStatus(expectedAccountScope: string, orderId: string, signal?: AbortSignal): Promise<ArkmeBeansTopupOrder> {
    signal = sdkScopedAccountSignal(this, signal)
    await requireJiwoBeans(this, expectedAccountScope, signal)
    return this.call('beans.topup.status', { expectedAccountScope, orderId }, signal)
  }

  async beansAiPointsProducts(expectedAccountScope: string, signal?: AbortSignal): Promise<ArkmeBeansAiPointsProductList> {
    signal = sdkScopedAccountSignal(this, signal)
    await requireJiwoBeans(this, expectedAccountScope, signal)
    return this.call('beans.aiPoints.products', { expectedAccountScope }, signal)
  }

  async purchaseAiPointsWithBeans(expectedAccountScope: string, input: ArkmeBeansPurchaseAiPointsInput, signal?: AbortSignal): Promise<ArkmeBeansPurchaseAiPointsResult> {
    signal = sdkScopedAccountSignal(this, signal)
    await requireJiwoBeans(this, expectedAccountScope, signal)
    return this.call('beans.aiPoints.purchase', { expectedAccountScope, ...input }, signal)
  }

  async beansSpendOrderStatus(expectedAccountScope: string, orderId: string, signal?: AbortSignal): Promise<ArkmeBeansSpendOrder> {
    signal = sdkScopedAccountSignal(this, signal)
    await requireJiwoBeans(this, expectedAccountScope, signal)
    return this.call('beans.aiPoints.status', { expectedAccountScope, orderId }, signal)
  }

  async state(signal?: AbortSignal): Promise<ArkmeProviderState> {
    return await this.call<ArkmeProviderState>('provider.state', undefined, signal)
  }

  /** Read current-account external AI grants. The returned manageUrl is the user confirmation surface. */
  async externalAiGrants(expectedAccountScope: string, after?: string, signal?: AbortSignal) {
    signal = sdkScopedAccountSignal(this, signal)
    if ((await this.capabilities(signal)).features.externalAiGrantsV1 !== true) throw new ArkmeClientError({code:'CAPABILITY_UNSUPPORTED',message:'当前 Provider 不支持外部 AI 授权管理，请升级',retryable:false})
    return await this.call<import('../../external-ai.js').ExternalAiGrantPage>('external-ai.grants.list', { expectedAccountScope, ...(after === undefined ? {} : { after }) }, signal)
  }

  /** Read the credential-free managed OpenAPI MCP lifecycle projection. */
  async openApiMcpStatus(signal?: AbortSignal): Promise<OpenApiMcpStatus> {
    return await this.call<OpenApiMcpStatus>('openapi.mcp.status', undefined, signal)
  }

  /** Retry a degraded managed MCP connection without exposing or accepting credentials. */
  async retryOpenApiMcp(signal?: AbortSignal): Promise<OpenApiMcpStatus> {
    return await this.call<OpenApiMcpStatus>('openapi.mcp.retry', undefined, signal)
  }

  async loginDevices(request: LoginDeviceRequest, signal?: AbortSignal): Promise<LoginDeviceResult> {
    if ((await this.capabilities(signal)).features.loginDevicesV1 !== true) throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前服务不支持登录设备管理', retryable: false })
    return this.call('account.devices', request, signal)
  }

  async deviceLockStatus(signal?: AbortSignal): Promise<ArkmeDeviceLockSnapshot> { return await this.call('device.lock.status', undefined, signal) }

  async lockDevice(signal?: AbortSignal): Promise<ArkmeDeviceLockSnapshot> { return await this.call('device.lock.lock', undefined, signal) }

  /** Requests the ordinary phone/native flow; never accepts authentication proof from callers. */
  async requestDeviceUnlock(signal?: AbortSignal): Promise<ArkmeDeviceLockSnapshot> { return await this.call('device.lock.unlock', undefined, signal) }

  async authStatus(signal?: AbortSignal): Promise<ArkmeAuthSnapshot> {
    return await this.call<ArkmeAuthSnapshot>('auth.status', undefined, signal)
  }

  /** User-entered credentials only: never persist them or pass them to model tools. */
  async loginByPassword(account: string, password: string, signal?: AbortSignal): Promise<ArkmeAuthSnapshot> {
    if (account.trim() === '' || account.trim().length > 254 || password === '' || password.length > 1024) {
      throw new TypeError('Account and password must be non-empty and within the supported length')
    }
    if ((await this.capabilities(signal)).features.passwordLogin !== true) {
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Provider 不支持账号密码登录，请升级', retryable: false })
    }
    return await this.call('auth.password.login', { account: account.trim(), password }, signal)
  }

  async listSelfRoles(expectedUserId: number, signal?: AbortSignal): Promise<ArkmeSelfRole[]> {
    await requireSelfRoles(this, signal)
    return await this.call('self-roles.list', { expectedUserId }, signal)
  }

  async createSelfRole(expectedUserId: number, name: string, avatarRef?: string, signal?: AbortSignal): Promise<ArkmeSelfRole> {
    await requireSelfRoles(this, signal)
    return await this.call('self-roles.create', { expectedUserId, name, ...(avatarRef === undefined ? {} : { avatarRef }) }, signal)
  }

  async updateSelfRole(expectedUserId: number, roleId: string, name: string | undefined, avatarRef?: string, signal?: AbortSignal): Promise<ArkmeSelfRole> {
    await requireSelfRoles(this, signal)
    return await this.call('self-roles.update', { expectedUserId, roleId, name, ...(avatarRef === undefined ? {} : { avatarRef }) }, signal)
  }

  async deleteSelfRole(expectedUserId: number, roleId: string, signal?: AbortSignal): Promise<{ok:true}> {
    await requireSelfRoles(this, signal)
    return await this.call('self-roles.delete', { expectedUserId, roleId }, signal)
  }

  async bindSelfRole(expectedUserId: number, sourceRef: string, recordUid: string, roleId: string, signal?: AbortSignal): Promise<ArkmeSelfRoleSnapshot> {
    await requireSelfRoles(this, signal)
    return await this.call('self-roles.bind', { expectedUserId, sourceRef, recordUid, roleId }, signal)
  }

  async profile(options: { refresh?: boolean; signal?: AbortSignal } = {}): Promise<ArkmeUserProfileSnapshot> {
    return await this.call<ArkmeUserProfileSnapshot>(
      options.refresh === true ? 'user.profile.refresh' : 'user.profile',
      undefined,
      options.signal,
    )
  }

  /** Employee-only current-state lookup for the user bound to a private-chat source. */
  async userBanStatus(sourceRef: string, signal?: AbortSignal): Promise<ArkmeUserBanSnapshot> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme private-chat source reference must not be empty')
    return await this.call<ArkmeUserBanSnapshot>('user-ban.status', { sourceRef }, signal)
  }

  async directMessageAdmission(sourceRef: string, signal?: AbortSignal): Promise<ArkmeDirectMessageAdmission> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme private-chat source reference must not be empty')
    if ((await this.capabilities(signal)).features.directMessageAdmission !== true) {
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持私聊拒收，请升级', retryable: false })
    }
    return await this.call('chat.direct-message-admission', { sourceRef }, signal)
  }

  async setDirectMessageRefusal(sourceRef: string, refused: boolean, expectedRevision: number, signal?: AbortSignal): Promise<ArkmeDirectMessageAdmission> {
    if (sourceRef.trim() === '' || typeof refused !== 'boolean' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new TypeError('Arkme private-chat refusal input is invalid')
    }
    if ((await this.capabilities(signal)).features.directMessageAdmission !== true) {
      throw new ArkmeClientError({ code: 'CAPABILITY_UNSUPPORTED', message: '当前 Arkme Provider 不支持私聊拒收，请升级', retryable: false })
    }
    return await this.call('chat.direct-message-refusal.set', { sourceRef, refused, expectedRevision }, signal)
  }

  /** Employee-only idempotent ban. Callers must obtain explicit human approval first. */
  async banPrivateChatUser(
    sourceRef: string,
    remark = '',
    signal?: AbortSignal,
  ): Promise<ArkmeUserBanRecord> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme private-chat source reference must not be empty')
    if (Array.from(remark.trim()).length > 255) throw new TypeError('Arkme user-ban remark must be at most 255 characters')
    return await this.call<ArkmeUserBanRecord>('user-ban.ban', { sourceRef, remark: remark.trim() }, signal)
  }

  /** Employee-only idempotent unban. Callers must obtain explicit human approval first. */
  async unbanPrivateChatUser(
    sourceRef: string,
    remark = '',
    signal?: AbortSignal,
  ): Promise<ArkmeUserBanRecord> {
    if (sourceRef.trim() === '') throw new TypeError('Arkme private-chat source reference must not be empty')
    if (Array.from(remark.trim()).length > 255) throw new TypeError('Arkme user-ban remark must be at most 255 characters')
    return await this.call<ArkmeUserBanRecord>('user-ban.unban', { sourceRef, remark: remark.trim() }, signal)
  }

  async backgroundSoundPreference(signal?: AbortSignal): Promise<ArkmeBackgroundSoundPreference> {
    return await this.call<ArkmeBackgroundSoundPreference>('settings.background-sound.get', {}, signal)
  }

  async updateBackgroundSoundPreference(
    enabled: boolean,
    signal?: AbortSignal,
    expectedUserId?: number,
  ): Promise<ArkmeBackgroundSoundPreference> {
    if (typeof enabled !== 'boolean') throw new TypeError('Arkme background-sound preference must be boolean')
    return await this.call<ArkmeBackgroundSoundPreference>(
      'settings.background-sound.update',
      { enabled, ...expectedUserIdParam(expectedUserId) },
      signal,
    )
  }

  /** Validate a candidate Arkme ID with the same one-time account rule used by the built-in UI. */
  async checkArkmeIdAvailability(arkmeId: string, signal?: AbortSignal): Promise<ArkmeIdAvailabilitySnapshot> {
    const normalized = arkmeId.trim()
    if (normalized === '') throw new TypeError('Arkme ID must not be empty')
    return await this.call<ArkmeIdAvailabilitySnapshot>('user.arkme-id.check', { arkmeId: normalized }, signal)
  }

  /** Set the current account Arkme ID once after explicit user confirmation. */
  async setArkmeIdOnce(arkmeId: string, signal?: AbortSignal): Promise<ArkmeIdMutationResult> {
    const normalized = arkmeId.trim()
    if (normalized === '') throw new TypeError('Arkme ID must not be empty')
    return await this.call<ArkmeIdMutationResult>('user.arkme-id.set', { arkmeId: normalized }, signal)
  }

  /** Send a phone verification code for login, first bind, or phone rebind depending on auth state. */
  async sendPhoneCode(phone: string, captcha: ArkmeCaptchaResult, signal?: AbortSignal): Promise<{ sent: true }> {
    const normalized = phone.replace(/[\s-]/g, '')
    if (!/^1[3-9][0-9]{9}$/.test(normalized)) throw new TypeError('Phone number is invalid')
    return await this.call<{ sent: true }>('auth.phone.send', { phone: normalized, captcha }, signal)
  }

  async checkPhoneUnbindEligibility(expectedUserId: number, signal?: AbortSignal): Promise<{ allowed: boolean }> {
    return await this.call('auth.phone.unbind.check', { expectedUserId }, signal)
  }

  async sendPhoneUnbindCode(captcha: ArkmeCaptchaResult, signal?: AbortSignal): Promise<{ sent: true }> {
    return await this.call('auth.phone.unbind.send', { captcha }, signal)
  }

  async unbindPhone(code: string, signal?: AbortSignal): Promise<ArkmeAuthSnapshot> {
    return await this.call('auth.phone.unbind', { code: code.trim() }, signal)
  }

  async verifyPhoneCode(phone: string, code: string, signal?: AbortSignal): Promise<ArkmeAuthSnapshot> {
    const normalized = phone.replace(/[\s-]/g, '')
    const normalizedCode = code.trim()
    if (!/^1[3-9][0-9]{9}$/.test(normalized)) throw new TypeError('Phone number is invalid')
    if (!/^[0-9]{6}$/.test(normalizedCode)) throw new TypeError('Phone verification code is invalid')
    return await this.call<ArkmeAuthSnapshot>('auth.phone.verify', { phone: normalized, code: normalizedCode }, signal)
  }

  async listOfficialNotifications(cursor?: string, signal?: AbortSignal): Promise<ArkmeOfficialNotificationPage> {
    await requireOfficialNotifications(this, signal); return this.call('official-notifications.list', { cursor }, signal)
  }

  async officialNotificationSummary(signal?: AbortSignal): Promise<ArkmeOfficialNotificationSummary> {
    await requireOfficialNotifications(this, signal); return this.call('official-notifications.summary', undefined, signal)
  }

  async officialNotificationDetail(id: string, signal?: AbortSignal): Promise<ArkmeOfficialNotification> {
    await requireOfficialNotifications(this, signal); return this.call('official-notifications.detail', { id }, signal)
  }

  async readOfficialNotifications(input: ArkmeOfficialNotificationRead, signal?: AbortSignal): Promise<ArkmeOfficialNotificationSummary> {
    await requireOfficialNotifications(this, signal); return this.call('official-notifications.read', { ...input }, signal)
  }

  async listMiniAppNotifications(
    options: { extensionId?: string; limit?: number; cursor?: string } = {},
    signal?: AbortSignal,
  ): Promise<ArkmeMiniAppNotificationPage> {
    await requireMiniAppNotifications(this, signal)
    return this.call('miniapps.notifications.list', {
      ...(options.extensionId ? { extensionId: options.extensionId } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.cursor ? { cursor: options.cursor } : {}),
    }, signal)
  }

  async miniAppNotificationSummary(signal?: AbortSignal): Promise<ArkmeMiniAppNotificationSummary> {
    await requireMiniAppNotifications(this, signal)
    return this.call('miniapps.notifications.summary', undefined, signal)
  }

  async markMiniAppNotificationsRead(
    input: ArkmeMiniAppNotificationReadInput,
    signal?: AbortSignal,
  ): Promise<ArkmeMiniAppNotificationReadResult> {
    await requireMiniAppNotifications(this, signal)
    return this.call('miniapps.notifications.mark-read', { ...input }, signal)
  }

  async listMiniAppNotificationRules(
    input: { extensionId: string; installationId?: string },
    signal?: AbortSignal,
  ): Promise<ArkmeMiniAppNotificationRulesResult> {
    await requireMiniAppNotifications(this, signal)
    return this.call('miniapps.notifications.rules.list', { ...input }, signal)
  }

  async toggleMiniAppNotificationRule(
    input: ArkmeMiniAppNotificationRuleToggleInput,
    signal?: AbortSignal,
  ): Promise<{ rule: ArkmeMiniAppNotificationRule }> {
    await requireMiniAppNotifications(this, signal)
    return this.call('miniapps.notifications.rules.toggle', { ...input }, signal)
  }

  async deleteMiniAppNotificationRule(
    input: ArkmeMiniAppNotificationRuleDeleteInput,
    signal?: AbortSignal,
  ): Promise<{ deleted: boolean }> {
    await requireMiniAppNotifications(this, signal)
    return this.call('miniapps.notifications.rules.delete', { ...input }, signal)
  }

  subscribe(listener: (state: ArkmeProviderState) => void, options: ArkmeSubscribeOptions = {}): () => void {
    const intervalMs = Math.min(60_000, Math.max(500, Math.trunc(options.intervalMs ?? 1_000)))
    let stopped = false
    let timeout: ReturnType<typeof setTimeout> | undefined
    let previousKey = ''
    const poll = async (): Promise<void> => {
      if (stopped) return
      try {
        const state = await this.state()
        if (stopped) return
        const key = `${state.authStatus}:${String(state.userId ?? '')}:${String(state.revision)}`
        if (key !== previousKey) {
          previousKey = key
          listener(state)
        }
      } catch (error) {
        options.onError?.(error)
      } finally {
        if (!stopped) { timeout = setTimeout(() => { void poll() }, intervalMs); (timeout as { unref?: () => void }).unref?.() }
      }
    }
    if (options.immediate === false) { timeout = setTimeout(() => { void poll() }, intervalMs); (timeout as { unref?: () => void }).unref?.() }
    else void poll()
    return () => {
      stopped = true
      if (timeout !== undefined) clearTimeout(timeout)
    }
  }
}

export type AuthAccountSdkMethods = Omit<AuthAccountSdkDomain, keyof ArkmeSdkCore>
