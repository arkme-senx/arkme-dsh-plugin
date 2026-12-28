// PARITY_SPEC: docs/feature-parity/arko-call-and-call-hub-presence.md
import { randomUUID } from 'node:crypto'
import { DeviceRegistrationService } from './device-registration-service.js'
import { ArkmeOutgoingCallBroker } from '../outgoing-call-broker.js'
import {
  ArkmeOutgoingCallError,
  type ArkmeOutgoingCallIntentClaim,
  type ArkmeOutgoingCallIntentResolutionInput,
  type ArkmeOutgoingCallMediaType,
  type ArkmeOutgoingCallPrepareResult,
  type ArkmeOutgoingCallToolResult,
  type ArkmeShareCallLink,
  type ArkmeCallReceiverPrepareResult,
} from '../outgoing-call-contract.js'
import { ProfileService } from './profile-service.js'
import { SourceService } from './source-service.js'
import { ArkmePluginError, ServiceRuntime, objectValue, stringValue } from './service.js'

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function listValue(value: unknown): unknown[] { return Array.isArray(value) ? value : [] }

function callDiag(label: string, detail: Record<string, unknown>): void {
  try { console.info(`dsh-arkme: call_diag service ${label}`, detail) } catch { console.info(`dsh-arkme: call_diag service ${label}`) }
}

export class OutgoingCallService {
  private readonly devices: DeviceRegistrationService
  private readonly stopDeviceScope: () => void
  private deviceScopeRevision = 0
  private readonly arkoCallStartActions = new Map<string, {
    state: 'executing' | 'pending_report' | 'reported'
    resultUid?: string
    clientResult?: Record<string, unknown>
    inFlightPromise?: Promise<{ ok: boolean; status: string }>
  }>()
  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly source: SourceService,
    private readonly profile: ProfileService,
    private readonly broker = new ArkmeOutgoingCallBroker(),
    devices?: DeviceRegistrationService,
  ) {
    this.devices = devices ?? new DeviceRegistrationService(runtime)
    this.stopDeviceScope = runtime.subscribeAccountScope(() => {
      const revision = ++this.deviceScopeRevision
      void runtime.accountScopedSession().then(session => {
        if (revision !== this.deviceScopeRevision) return
        if (session) this.devices.start(session)
        else this.devices.dispose()
      }).catch(() => undefined)
    })
  }
  async reportIMReady(accountUserId: number, registrationId: string): Promise<void> {
    await this.devices.ready(accountUserId, registrationId)
  }
  reportDeviceActivity(): void { this.devices.activity() }


  clearUser(userId: number, reason: string): void {
    callDiag('clear_user', { userId, reason })
    this.deviceScopeRevision += 1
    this.devices.clearUser(userId)
    this.broker.clearUser(userId, reason)
  }

  dispose(): void {
    callDiag('dispose', {})
    this.deviceScopeRevision += 1
    this.stopDeviceScope()
    this.devices.dispose()
    this.broker.dispose()
  }

  async createShareCallLink(mediaType: ArkmeOutgoingCallMediaType): Promise<ArkmeShareCallLink> {
    if (mediaType !== 'audio' && mediaType !== 'video') throw new ArkmePluginError('call-media-invalid', '通话类型无效', false, 400)
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedWebrtcPost<Record<string, unknown>>(
      '/api/v1/trtc/share-call-link/create', { call_media_type: mediaType === 'video' ? 1 : 0 }, session,
    )
    const current = await this.runtime.accountScopedSession()
    if (current?.userId !== session.userId || current.refreshToken !== session.refreshToken) {
      throw new ArkmePluginError('call-account-changed', '登录账号已变化，请重试', false, 409)
    }
    const profile = objectValue(data.sharer_profile)
    let url: URL
    try { url = new URL(stringValue(data.call_url), this.runtime.config.webrtcBaseUrl) }
    catch { throw new ArkmePluginError('call-link-invalid', '通话邀请链接无效，请重试', true, 502) }
    if (url.origin !== new URL(this.runtime.config.webrtcBaseUrl).origin || url.protocol !== 'https:'
      || url.pathname !== '/share-call' || !url.searchParams.get('token')?.trim() || url.username || url.password
      || numberValue(data.expires_at) <= Date.now() || data.call_media_type !== (mediaType === 'video' ? 1 : 0)
      || numberValue(profile.user_id) !== session.userId) {
      throw new ArkmePluginError('call-link-invalid', '通话邀请链接无效，请重试', true, 502)
    }
    return { callUrl: url.href, expiresAtMillis: numberValue(data.expires_at), mediaType,
      sharerDisplayName: stringValue(profile.display_name).trim() || 'Arkme 用户' }
  }

  async prepareCallReceiver(): Promise<ArkmeCallReceiverPrepareResult> {
    const session = await this.runtime.requireSession()
    this.devices.start(session)
    const profile = (await this.profile.refreshProfile()).profile
    if (profile === null) throw new ArkmePluginError('profile-contract-invalid', '无法读取当前账号资料', true, 502)
    const credentials = await this.runtime.authenticatedWebrtcPost<Record<string, unknown>>('/api/v1/trtc/credentials', {}, session)
    const current = await this.runtime.accountScopedSession()
    if (current?.userId !== session.userId || current.refreshToken !== session.refreshToken) {
      throw new ArkmePluginError('call-account-changed', '登录账号已变化，请重试', false, 409)
    }
    const sdkAppId = numberValue(credentials.sdk_app_id)
    const userId = stringValue(credentials.user_id).trim()
    const userSig = stringValue(credentials.user_sig).trim()
    if (!Number.isSafeInteger(sdkAppId) || sdkAppId <= 0 || userId === '' || userSig === '') {
      throw new ArkmePluginError('call-credentials-invalid', '桌面通话初始化失败', true, 502)
    }
    return { accountUserId: session.userId, bootstrap: {
      sdkAppId, userId, userSig, nickName: profile.displayName.trim() || 'Arkme 用户', avatar: '', outgoingOnly: false,
    } }
  }

  async claimIncomingCall(callRequestId: string): Promise<{ expiresAtMillis: number }> {
    const session = await this.runtime.requireSession()
    return { expiresAtMillis: this.broker.acquireLease(session.userId, callRequestId) }
  }

  async requestOutgoingCall(
    sourceRef: string,
    mediaType: ArkmeOutgoingCallMediaType,
    signal?: AbortSignal,
  ): Promise<ArkmeOutgoingCallToolResult> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(sourceRef, session.userId)
    if (source.kind !== 'private_chat') {
      throw new ArkmePluginError('call-source-invalid', '仅支持向私聊用户发起通话', false)
    }
    callDiag('request_outgoing_call', {
      userId: session.userId,
      sourceRef,
      displayName: source.displayName,
      mediaType,
    })
    return await this.broker.request({
      userId: session.userId,
      sourceRef,
      displayName: source.displayName,
      mediaType,
      ...(signal === undefined ? {} : { signal }),
    })
  }

  async claimOutgoingCallIntent(): Promise<ArkmeOutgoingCallIntentClaim | null> {
    const session = await this.runtime.requireSession()
    const claim = this.broker.claim(session.userId)
    if (claim !== null) callDiag('claim_intent', {
      userId: session.userId,
      intentId: claim.intentId,
      callRequestId: claim.callRequestId,
      mediaType: claim.mediaType,
      displayName: claim.displayName,
    })
    return claim
  }

  async resolveOutgoingCallIntent(
    input: Omit<ArkmeOutgoingCallIntentResolutionInput, 'userId'>,
  ): Promise<void> {
    const session = await this.runtime.requireSession()
    callDiag('resolve_intent', {
      userId: session.userId,
      intentId: input.intentId,
      status: input.outcome.status,
      code: input.outcome.status === 'failed' ? input.outcome.code : undefined,
    })
    this.broker.resolveIntent({ ...input, userId: session.userId })
  }

  async prepareOutgoingCall(input: {
    sourceRef: string
    mediaType: ArkmeOutgoingCallMediaType
    callRequestId: string
    signal?: AbortSignal
  }): Promise<ArkmeOutgoingCallPrepareResult> {
    const session = await this.runtime.requireSession()
    const source = await this.source.openSourceRef(input.sourceRef, session.userId)
    if (source.kind !== 'private_chat') {
      throw new ArkmePluginError('call-source-invalid', '仅支持向私聊用户发起通话', false)
    }
    callDiag('prepare_start', {
      userId: session.userId,
      sourceRef: input.sourceRef,
      mediaType: input.mediaType,
      callRequestId: input.callRequestId,
    })
    this.broker.acquireLease(session.userId, input.callRequestId)
    try {
      const detail = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/detail',
        { chat_session_uid: source.ownerRef },
        session,
        input.signal,
      )
      const chatSession = objectValue(detail.session)
      const sessionUid = stringValue(chatSession.chat_session_uid).trim()
      const sessionKind = numberValue(chatSession.session_kind)
      if (sessionUid !== source.ownerRef || (sessionKind !== 1 && sessionKind !== 3)) {
        throw new ArkmePluginError('call-source-invalid', '当前私聊会话不可用，请刷新后重试', false, 409)
      }
      const counterpart = objectValue(detail.private_counterpart)
      const supplement = objectValue(detail.private_supplement)
      const counterpartUserId = numberValue(counterpart.user_id)
      if (!Number.isSafeInteger(counterpartUserId) || counterpartUserId <= 0 || counterpartUserId === session.userId) {
        throw new ArkmePluginError('call-peer-unavailable', '当前私聊用户不可用，请刷新后重试', false, 409)
      }
      callDiag('prepare_peer_resolved', {
        userId: session.userId,
        callRequestId: input.callRequestId,
        counterpartUserId,
        mediaType: input.mediaType,
      })
      const detailDisplayName = stringValue(
        supplement.remark ?? supplement.counterpart_name_snapshot ?? counterpart.display_name_snapshot
        ?? supplement.pending_name ?? counterpart.visible_phone,
      ).trim()
      const [caller, publicProfiles, credentials] = await Promise.all([
        this.profile.refreshProfileForSession(session),
        this.profile.publicProfilesByUserIds([counterpartUserId], session, input.signal),
        this.runtime.authenticatedWebrtcPost<Record<string, unknown>>(
          '/api/v1/trtc/credentials', {}, session, input.signal,
        ),
      ])
      const callerProfile = caller.profile
      if (callerProfile === null) {
        throw new ArkmePluginError('profile-contract-invalid', 'Arkme 个人资料响应不完整', false, 502)
      }
      const peerProfile = publicProfiles.get(counterpartUserId)
      const displayName = detailDisplayName || peerProfile?.displayName || source.displayName || 'Arkme 用户'
      const sdkAppId = numberValue(credentials.sdk_app_id)
      const trtcUserId = stringValue(credentials.user_id).trim()
      const userSig = stringValue(credentials.user_sig).trim()
      if (!Number.isSafeInteger(sdkAppId) || sdkAppId <= 0 || trtcUserId === '' || userSig === '') {
        throw new ArkmePluginError('call-credentials-invalid', '桌面通话初始化失败', true, 502)
      }
      const callerName = callerProfile.displayName.trim() || 'Arkme 用户'
      const callerAvatarRef = callerProfile.avatarRef.trim()
      let blockedPrecheck: Record<string, unknown> | undefined
      try {
        const precheck = await this.runtime.authenticatedWebrtcPost<Record<string, unknown>>(
          '/api/v1/trtc/create-room/precheck',
          {
            shared_topic_id: 0,
            chat_session_uid: source.ownerRef,
            callee_user_ids: [counterpartUserId],
            call_media_type: input.mediaType === 'video' ? 1 : 0,
          },
          session,
          input.signal,
        )
        blockedPrecheck = listValue(precheck.items)
          .map(item => objectValue(item))
          .find(item => numberValue(item.user_id ?? item.userId) === counterpartUserId && item.can_call === false)
      } catch (precheckError) {
        if (input.signal?.aborted || (precheckError instanceof Error && precheckError.name === 'AbortError')) throw precheckError
        callDiag('precheck_fallback', {
          userId: session.userId,
          callRequestId: input.callRequestId,
          error: precheckError instanceof Error ? precheckError.message : String(precheckError),
        })
      }
      if (blockedPrecheck !== undefined) {
        const message = stringValue(blockedPrecheck.message).trim() || '对方当前暂不支持接听通话，建议先发消息联系'
        throw new ArkmePluginError('call-peer-unavailable', message, false, 409)
      }
      const room = await this.runtime.authenticatedWebrtcPost<Record<string, unknown>>(
        '/api/v1/trtc/create-room',
        {
          shared_topic_id: 0,
          chat_session_uid: source.ownerRef,
          callee_user_ids: [counterpartUserId],
          include_call_notification_policy: true,
          call_media_type: input.mediaType === 'video' ? 1 : 0,
          caller_name: callerName,
          ...(callerAvatarRef === '' ? {} : {
            sender_avatar_url: callerAvatarRef,
            caller_avatar_url: callerAvatarRef,
          }),
        },
        session,
        input.signal,
      )
      const roomId = stringValue(room.room_id).trim()
      const calleeAccounts = [...new Set(listValue(room.callee_accounts)
        .map(value => stringValue(value).trim())
        .filter(value => value !== ''))]
      if (roomId === '') {
        throw new ArkmePluginError('call-room-invalid', '呼叫房间创建失败，请重试', true, 502)
      }
      if (calleeAccounts.length === 0) {
        throw new ArkmePluginError('call-peer-unavailable', '对方未开通通话，请对方先登录后再试', false, 409)
      }
      callDiag('prepare_room_created', {
        userId: session.userId,
        callRequestId: input.callRequestId,
        roomId,
        mediaType: input.mediaType,
        calleeCount: calleeAccounts.length,
      })
      const sharedTopicId = numberValue(room.shared_topic_id)
      const mutedCalleeAccounts = calleeAccounts.filter(account => listValue(room.call_push_disabled_accounts).includes(account))
      const userData = JSON.stringify({
        sharedTopicId: sharedTopicId > 0 ? sharedTopicId : 0,
        sourceTag: 'arkme-private-chat-header',
        ...(mutedCalleeAccounts.length === 0 ? {} : { arkmeCallNotification: { version: 1, roomId, mutedAccounts: mutedCalleeAccounts } }),
        callerName,
        callerAvatar: '',
      })
      const description = input.mediaType === 'video' ? '邀请你进行视频通话' : '邀请你进行语音通话'
      return {
        callRequestId: input.callRequestId,
        displayName,
        ...(peerProfile === undefined ? {} : {
          peerAvatarRef: await this.profile.sealProfileImageRef(session.userId, counterpartUserId),
        }),
        bootstrap: {
          sdkAppId,
          userId: trtcUserId,
          userSig,
          nickName: callerName,
          avatar: '',
          outgoingOnly: true,
        },
        call: {
          roomId,
          mediaType: input.mediaType,
          calleeAccounts,
          calleeName: displayName,
          calleeAvatar: '',
          callerName,
          callerAvatar: '',
          timeoutSec: 30,
          userData,
          offlinePushInfo: {
            isDisablePush: mutedCalleeAccounts.length === calleeAccounts.length,
            title: callerName,
            description,
            extension: userData,
            ignoreIOSBadge: true,
            iOSPushType: 1,
          },
        },
      }
    } catch (error) {
      callDiag('prepare_failed_release', {
        userId: session.userId,
        callRequestId: input.callRequestId,
        error: error instanceof Error ? error.message : String(error),
      })
      this.broker.releaseLease(session.userId, input.callRequestId)
      throw error
    }
  }

  async heartbeatOutgoingCall(callRequestId: string): Promise<{ expiresAtMillis: number }> {
    const session = await this.runtime.requireSession()
    const expiresAtMillis = this.broker.heartbeatLease(session.userId, callRequestId)
    callDiag('heartbeat', { userId: session.userId, callRequestId, expiresAtMillis })
    return { expiresAtMillis }
  }

  async releaseOutgoingCall(callRequestId: string): Promise<void> {
    const session = await this.runtime.requireSession()
    callDiag('release', { userId: session.userId, callRequestId })
    this.broker.releaseLease(session.userId, callRequestId)
  }

  clearArkoCallStartState(): void {
    this.arkoCallStartActions.clear()
  }

  async runArkoCallStartAction(
    input: {
      sessionId: number
      assistantMsgId: number
      runUid: string
      actionUid: string
      toolCallId: string
      toolName: string
      clientActionKind: string
      policy: Record<string, unknown>
    },
    submitClientAction: (payload: {
      sessionId: number
      assistantMsgId: number
      runUid: string
      actionUid: string
      resultUid: string
      toolCallId: string
      toolName: string
      clientActionKind: string
      clientResult: Record<string, unknown>
    }, signal?: AbortSignal) => Promise<{ ok: true }>,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; status: string }> {
    const session = await this.runtime.requireSession()
    const actionUid = input.actionUid.trim()
    const toolCallId = input.toolCallId.trim()
    if (actionUid === '' || toolCallId === '' || input.clientActionKind.trim() !== 'client.call.start.v1') {
      throw new ArkmePluginError('arko-call-action-invalid', '通话动作参数无效', false, 400)
    }
    const dedupeKey = `${String(session.userId)}:${actionUid}`
    const existing = this.arkoCallStartActions.get(dedupeKey)
    if (existing?.state === 'reported') {
      return { ok: true, status: 'deduped' }
    }
    if (existing?.inFlightPromise !== undefined) {
      return await existing.inFlightPromise
    }

    const work = (async (): Promise<{ ok: boolean; status: string }> => {
      let entry = this.arkoCallStartActions.get(dedupeKey)
      if (entry === undefined) {
        if (this.arkoCallStartActions.size >= 256) {
          for (const [k, v] of this.arkoCallStartActions) {
            if (v.state === 'reported') {
              this.arkoCallStartActions.delete(k)
              break
            }
          }
        }
        entry = { state: 'executing' }
        this.arkoCallStartActions.set(dedupeKey, entry)
        let clientResult: Record<string, unknown>
        try {
          clientResult = await this.executeArkoCallStartPolicy(input.policy, signal)
        } catch (error) {
          this.arkoCallStartActions.delete(dedupeKey)
          throw error
        }
        entry.state = 'pending_report'
        entry.resultUid = randomUUID()
        entry.clientResult = clientResult
      } else if (entry.state === 'executing') {
        const rawChat = typeof input.policy.chat_session_uid === 'string' ? input.policy.chat_session_uid.trim() : ''
        const rawMedia = typeof input.policy.media_type === 'string' && input.policy.media_type.trim().toLowerCase() === 'video' ? 'video' : 'audio'
        entry.state = 'pending_report'
        entry.resultUid = randomUUID()
        entry.clientResult = {
          status: 'already_consumed',
          chat_session_uid: rawChat,
          media_type: rawMedia,
          code: 'action_already_consumed',
        }
      }

      const resultUid = entry.resultUid ?? randomUUID()
      const clientResult = entry.clientResult ?? { status: 'failed', code: 'call_start_failed' }
      entry.resultUid = resultUid
      entry.clientResult = clientResult

      let reported = false
      for (const delayMs of [0, 1500, 3500]) {
        if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs))
        try {
          await submitClientAction({
            sessionId: input.sessionId,
            assistantMsgId: input.assistantMsgId,
            runUid: input.runUid,
            actionUid,
            resultUid,
            toolCallId,
            toolName: input.toolName.trim() || 'start_call',
            clientActionKind: 'client.call.start.v1',
            clientResult,
          }, signal)
          reported = true
          break
        } catch {
          if (signal?.aborted) break
        }
      }
      if (reported) entry.state = 'reported'
      return { ok: reported, status: typeof clientResult.status === 'string' ? clientResult.status : 'failed' }
    })()

    const tracked = this.arkoCallStartActions.get(dedupeKey)
    if (tracked !== undefined) tracked.inFlightPromise = work
    try {
      return await work
    } finally {
      const current = this.arkoCallStartActions.get(dedupeKey)
      if (current?.inFlightPromise === work) {
        delete current.inFlightPromise
      }
    }
  }

  /**
   * Executes Arko's deferred `client.call.start.v1` action inside the main process:
   * re-verifies private chat ownership and privacy lock, seals an account-bound sourceRef,
   * delegates to OutgoingCallBroker/OutgoingCallRuntime (which runs `/precheck` + `/create-room`
   * + native Electron call window), and returns a structured client_result payload.
   */
  async executeArkoCallStartPolicy(
    rawPolicy: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const schema = stringValue(rawPolicy.schema).trim()
    const chatSessionUid = stringValue(rawPolicy.chat_session_uid).trim()
    const rawMedia = stringValue(rawPolicy.media_type).trim().toLowerCase() || 'audio'
    const targetNameFromPolicy = stringValue(rawPolicy.target_name).trim()
    if (schema !== 'arkme.call_start.v1' || chatSessionUid === '' || chatSessionUid.length > 128
      || (rawMedia !== 'audio' && rawMedia !== 'video')) {
      return {
        status: 'failed',
        chat_session_uid: chatSessionUid,
        media_type: rawMedia === 'video' ? 'video' : 'audio',
        ...(targetNameFromPolicy === '' ? {} : { target_name: targetNameFromPolicy }),
        code: 'invalid_policy',
        message: '通话参数无效，请重试',
      }
    }
    const mediaType: ArkmeOutgoingCallMediaType = rawMedia === 'video' ? 'video' : 'audio'
    const session = await this.runtime.requireSession()

    let resolvedName = targetNameFromPolicy
    try {
      const detail = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
        '/api/v1/chats/detail',
        { chat_session_uid: chatSessionUid },
        session,
        signal,
      )
      const chatSession = objectValue(detail.session)
      const sessionUid = stringValue(chatSession.chat_session_uid).trim()
      const sessionKind = numberValue(chatSession.session_kind)
      const policy = objectValue(detail.policy)
      const privacyLocked = detail.privacy_locked === true || policy.privacy_state === 2
      if (privacyLocked) {
        return {
          status: 'privacy_locked',
          chat_session_uid: chatSessionUid,
          media_type: mediaType,
          ...(resolvedName === '' ? {} : { target_name: resolvedName }),
          code: 'chat_privacy_locked',
          message: '该对话已开启隐私锁，请先前往对话解锁后再发起通话',
        }
      }
      if (sessionUid !== chatSessionUid || sessionKind !== 1) {
        return {
          status: 'failed',
          chat_session_uid: chatSessionUid,
          media_type: mediaType,
          ...(resolvedName === '' ? {} : { target_name: resolvedName }),
          code: 'invalid_target',
          message: '仅支持向单聊联系人发起语音或视频通话',
        }
      }
      const counterpart = objectValue(detail.private_counterpart)
      const supplement = objectValue(detail.private_supplement)
      const counterpartUserId = numberValue(counterpart.user_id)
      if (!Number.isSafeInteger(counterpartUserId) || counterpartUserId <= 0 || counterpartUserId === session.userId) {
        return {
          status: 'failed',
          chat_session_uid: chatSessionUid,
          media_type: mediaType,
          ...(resolvedName === '' ? {} : { target_name: resolvedName }),
          code: 'invalid_target',
          message: '当前私聊联系人不可用，请刷新后重试',
        }
      }
      if (resolvedName === '') {
        resolvedName = stringValue(
          supplement.remark ?? supplement.counterpart_name_snapshot ?? counterpart.display_name_snapshot ?? supplement.pending_name,
        ).trim() || 'Arkme 用户'
      }
    } catch (error) {
      return {
        status: 'failed',
        chat_session_uid: chatSessionUid,
        media_type: mediaType,
        ...(resolvedName === '' ? {} : { target_name: resolvedName }),
        code: error instanceof ArkmePluginError ? error.code : 'chat_access_failed',
        message: error instanceof Error ? error.message : '读取会话信息失败，请稍后重试',
      }
    }

    try {
      const sourceRef = await this.source.sealSourceRef(session.userId, 'private_chat', chatSessionUid, resolvedName || '私聊')
      const outcome = await this.requestOutgoingCall(sourceRef, mediaType, signal)
      return {
        status: 'started',
        chat_session_uid: chatSessionUid,
        media_type: mediaType,
        target_name: outcome.displayName || resolvedName,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '发起通话失败，请稍后重试'
      const rawCode = error instanceof ArkmeOutgoingCallError || error instanceof ArkmePluginError
        ? error.code
        : 'call_start_failed'
      if (rawCode === 'call-permission-denied') {
        return {
          status: 'permission_denied',
          chat_session_uid: chatSessionUid,
          media_type: mediaType,
          target_name: resolvedName,
          code: mediaType === 'video' ? 'camera_or_microphone_denied' : 'microphone_denied',
          message,
        }
      }
      if (rawCode === 'call-active') {
        return {
          status: 'busy_in_call',
          chat_session_uid: chatSessionUid,
          media_type: mediaType,
          target_name: resolvedName,
          code: 'busy_in_call',
          message,
        }
      }
      if (rawCode === 'call-peer-unavailable') {
        return {
          status: 'precheck_unavailable',
          chat_session_uid: chatSessionUid,
          media_type: mediaType,
          target_name: resolvedName,
          code: 'callee_call_unavailable',
          message,
        }
      }
      if (rawCode === 'call-cancelled') {
        return {
          status: 'cancelled',
          chat_session_uid: chatSessionUid,
          media_type: mediaType,
          target_name: resolvedName,
          code: 'client_action_cancelled',
          message,
        }
      }
      return {
        status: 'failed',
        chat_session_uid: chatSessionUid,
        media_type: mediaType,
        target_name: resolvedName,
        code: rawCode.replace(/-/g, '_'),
        message,
      }
    }
  }
}
