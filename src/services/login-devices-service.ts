import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import type { LoginDeviceRequest, LoginDeviceResult, LoginDevice, DeviceOperation } from '../login-devices-contract.js'
import { ArkmePluginError, type ServiceRuntime } from './service.js'

export type SystemAccountTransportTarget = 'auth' | 'openapi' | 'push'

export type SystemAccountTransportRequest =
  | { action: 'context'; expectedUserId?: number }
  | {
    action: 'post'
    target: SystemAccountTransportTarget
    path: string
    body?: Record<string, unknown>
    includeDeviceInstance?: boolean
    rawJson?: boolean
    timeoutMs?: number
    expectedUserId?: number
  }

export interface SystemAccountTransportResponse {
  environment: string
  userId: number
  clientId: number
  deviceInstanceId?: string
  status: number
  data: Record<string, unknown>
}

const ALLOWED_SYSTEM_ACCOUNT_PATH_RE = /^\/(?:api\/v1|oauth)\/[A-Za-z0-9/_-]+$/

function parseJwtClientId(accessToken: string): number {
  try {
    const parts = accessToken.split('.')
    if (parts.length < 2) return 0
    const claims = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>
    const raw = claims.client_id ?? claims.clientId
    const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : 0
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0
  } catch {
    return 0
  }
}

type Ref = { scope: string; type: 'device' | 'cursor' | 'ticket'; expires: number; value: Record<string, unknown> }
const invalid = () => new ArkmePluginError('login-devices-invalid', '设备状态已变化，请刷新后重试', false, 409)
function object(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid()
  return raw as Record<string, unknown>
}
function integer(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) throw invalid()
  return raw
}
function text(raw: unknown, max = 512): string {
  if (typeof raw !== 'string' || raw.length > max) throw invalid()
  return raw
}

/** The only owner for UI, SDK and Tools; no polling, per-window cache or credentials in projections. */
export class LoginDevicesService {
  constructor(private readonly runtime: ServiceRuntime, private readonly now = Date.now) {}
  private refKey: Promise<Buffer> | undefined
  private freshListsUntil = 0
  private key() {
    return this.refKey ??= this.runtime.stateStore.uniqueCode().then(secret => createHash('sha256').update('login-devices:v1:').update(secret).digest()).catch(error => { this.refKey = undefined; throw error })
  }
  private async seal(scope: string, type: Ref['type'], value: Ref['value'], lifetime = 15 * 60_000) {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', await this.key(), iv)
    const encrypted = Buffer.concat([cipher.update(JSON.stringify({ scope, type, value, expires: this.now() + lifetime })), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url')
  }
  private async open(scope: string, type: Ref['type'], input: unknown, allowExpired = false) {
    try {
      const bytes = Buffer.from(text(input, 4096), 'base64url')
      if (bytes.length < 29) throw invalid()
      const decipher = createDecipheriv('aes-256-gcm', await this.key(), bytes.subarray(0, 12))
      decipher.setAuthTag(bytes.subarray(12, 28))
      const ref = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')) as Ref
      if (ref.type !== type || ref.scope !== scope || !Number.isFinite(ref.expires) || (!allowExpired && ref.expires <= this.now())) throw invalid()
      return object(ref.value)
    } catch { throw invalid() }
  }
  private async session(scope: string) {
    const session = await this.runtime.requireSession()
    if (scope !== `${this.runtime.config.environment}:${session.userId}`) throw new ArkmePluginError('login-devices-account-changed', '账号已切换，请重新打开设备管理', false, 409)
    return session
  }
  async execute(input: LoginDeviceRequest, signal?: AbortSignal): Promise<LoginDeviceResult> {
    const request = object(input) as unknown as LoginDeviceRequest
    const scope = text(request.accountScope, 128), session = await this.session(scope)
    const binding = (credentials: typeof session) => {
      let sid: unknown
      try { sid = JSON.parse(Buffer.from(credentials.accessToken.split('.')[1] ?? '', 'base64url').toString('utf8')).sid } catch { /* Older credentials are bound to their refresh identity. */ }
      return createHash('sha256').update(typeof sid === 'string' && sid ? sid : credentials.refreshToken).digest('hex')
    }
    const login = binding(session), refScope = `${scope}:${login}`
    const requestScope = this.runtime.requestScope(session.userId), readPrefix = `login-devices:${login}:`
    const check = async () => { if (binding(await this.session(scope)) !== login) throw new ArkmePluginError('login-devices-account-changed', '登录状态已变化，请重新打开设备管理', false, 409) }
    const read = async (path: string, body: Record<string, unknown>) => {
      if ((path === 'list' || path === 'trusted') && this.freshListsUntil > this.now()) body = { ...body, fresh: true }
      const revision = this.runtime.readRevision(requestScope)
      const raw = await this.runtime.authenticatedAuthReadPost<unknown>(`/api/v1/login-devices/${path}`, body, session, signal, {
        key: `${readPrefix}${path}:${JSON.stringify(body)}`, cacheMs: 0, failureCooldownMs: 0, cancelWhenUnobserved: true,
      })
      await check()
      if (this.runtime.readRevision(requestScope) !== revision) throw invalid()
      return object(raw)
    }
    const write = async (path: string, body: Record<string, unknown>) => {
      this.runtime.invalidateKey(requestScope, readPrefix)
      try {
        const raw = await this.runtime.authenticatedAuthPost<unknown>(`/api/v1/login-devices/${path}`, body, session, signal)
        await check()
        return object(raw)
      } finally {
        // Cover the owner's five-second display cache and a bounded in-flight fill, including unknown write outcomes.
        this.freshListsUntil = Math.max(this.freshListsUntil, this.now() + 10_000)
        this.runtime.invalidateKey(requestScope, readPrefix)
      }
    }
    switch (request.action) {
      case 'list': case 'trusted': {
        const after = request.cursor ? await this.open(refScope, 'cursor', request.cursor) : { page: request.action, after: 0 }
        if (after.page !== request.action) throw invalid()
        const raw = await read(request.action, { after_client_id: integer(after.after), limit: 50 })
        if (!Array.isArray(raw.items) || raw.items.length > 50 || typeof raw.count_complete !== 'boolean') throw invalid()
        const capabilities = object(raw.capabilities)
        const items: LoginDevice[] = await Promise.all(raw.items.map(async item => {
          const d = object(item), client = integer(d.client_id), revision = integer(d.revision), sid = text(d.session_ref, 128)
          if (!client || !revision || !/^[A-Za-z0-9_-]{16,128}$/.test(sid) || typeof d.is_current !== 'boolean') throw invalid()
          return {
            id: createHash('sha256').update(await this.key()).update(`${scope}:${client}`).digest('hex'),
            ref: await this.seal(refScope, 'device', { client_id: client, session_ref: sid, revision, name: text(d.name, 120), current: d.is_current, platform: text(d.platform, 32) }),
            name: text(d.name, 120), platform: text(d.platform, 32), isCurrent: d.is_current,
            presence: d.presence === 'online' || d.presence === 'offline' ? d.presence : 'unknown',
            lastActiveAt: d.last_active_at ? integer(d.last_active_at) : null,
            canLogout: capabilities.logout === true && !d.is_current, canForget: capabilities.trusted === true && !d.is_current,
            notificationsSupported: d.notifications_supported === true,
          }
        }))
        const next = integer(raw.next_client_id)
        return { accountScope: scope, items, total: integer(raw.total), countComplete: raw.count_complete,
          observedAt: integer(raw.server_time), ...(next ? { cursor: await this.seal(refScope, 'cursor', { page: request.action, after: next }) } : {}) }
      }
      case 'events': {
        const cursor = request.cursor ? await this.open(refScope, 'cursor', request.cursor) : { page: 'events', after: '' }
        if (cursor.page !== 'events') throw invalid()
        const raw = await read('events', { cursor: text(cursor.after, 256), limit: 50 })
        if (!Array.isArray(raw.items) || raw.items.length > 50) throw invalid()
        const items = raw.items.map(item => { const e = object(item); return { id: text(e.id, 160), at: integer(e.at), name: text(e.name, 120), kind: text(e.kind, 32), method: e.method === undefined ? '' : text(e.method, 64) } })
        return { accountScope: scope, items, coverageStart: integer(raw.coverage_start), ...(raw.next_cursor ? { cursor: await this.seal(refScope, 'cursor', { page: 'events', after: text(raw.next_cursor, 256) }) } : {}) }
      }
      case 'prepare': {
        if (request.kind !== 'logout' && request.kind !== 'forget') throw invalid()
        const d = await this.open(refScope, 'device', request.ref)
        if (d.current) throw invalid()
        const ticket = await this.seal(refScope, 'ticket', { ...d, kind: request.kind, request_id: randomUUID() }, 5 * 60_000)
        return { accountScope: scope, ticket, kind: request.kind, name: text(d.name, 120), expiresAt: this.now() + 5 * 60_000 }
      }
      case 'confirm': case 'operation': {
        const d = await this.open(refScope, 'ticket', request.ticket, request.action === 'operation')
        if (d.kind !== 'logout' && d.kind !== 'forget') throw invalid()
        const result = (raw?: Record<string, unknown>): DeviceOperation => {
          let applied = false
          if (raw && raw.found !== false) {
            const receipt = object(raw.operation)
            if (receipt.request_id !== d.request_id || receipt.kind !== d.kind || integer(receipt.revision) !== integer(d.revision) + 1) throw invalid()
            applied = raw.credential_revoked === true
          }
          return { accountScope: scope, ticket: request.ticket, kind: d.kind as 'logout' | 'forget', state: applied ? 'applied' : 'unknown',
            cleanup: raw?.cleanup_state === 'complete' ? 'complete' : 'pending' }
        }
        if (request.action === 'operation') return result(await read('operation', { client_id: d.client_id, request_id: d.request_id }))
        try { return result(await write(d.kind, { client_id: d.client_id, session_ref: d.session_ref, revision: d.revision, request_id: d.request_id })) }
        catch (error) {
          if (error instanceof ArkmePluginError && (error.httpStatus === 409 || error.httpStatus === 400 || error.code === 'login-devices-account-changed')) throw error
          // A lost acknowledgement never authorizes a new operation ID.
          await check()
          try { return result(await read('operation', { client_id: d.client_id, request_id: d.request_id })) }
          catch { await check(); return result() }
        }
      }
      case 'notifications': case 'set-notifications': {
        const d = await this.open(refScope, 'device', request.ref)
        if (d.platform !== 'ios' && d.platform !== 'android') throw invalid()
        const body = { client_id: d.client_id, session_ref: d.session_ref }
        let raw: Record<string, unknown>
        if (request.action === 'set-notifications') {
          if (typeof request.messages !== 'boolean' || typeof request.calls !== 'boolean' || !/^[A-Za-z0-9_-]{16,128}$/.test(request.requestId)) throw invalid()
          raw = await write('notifications/set', { ...body, messages: request.messages, calls: request.calls, revision: integer(request.revision), request_id: request.requestId })
        } else raw = await read('notifications/get', body)
        if (typeof raw.messages !== 'boolean' || typeof raw.calls !== 'boolean' || typeof raw.supported !== 'boolean') throw invalid()
        return { accountScope: scope, name: text(d.name, 120), messages: raw.messages, calls: raw.calls, supported: raw.supported, revision: integer(raw.revision) }
      }
      default: throw invalid()
    }
  }

  /**
   * Authenticated multi-service transport backing the verified `account-devices` System MiniApp bridge.
   * Reuses the active account session, automatic 401 refresh, and bound desktop `device_control` instance ID.
   */
  async systemAccountTransport(
    request: SystemAccountTransportRequest,
    resolveDeviceInstanceId: (userId: number) => string | undefined,
    signal?: AbortSignal,
  ): Promise<SystemAccountTransportResponse> {
    let session = await this.runtime.requireSession()
    if (request.expectedUserId !== undefined && request.expectedUserId > 0 && session.userId !== request.expectedUserId) {
      throw new ArkmePluginError('login-devices-account-changed', '账号已切换，请重新打开设备管理', false, 409)
    }
    const clientId = parseJwtClientId(session.accessToken)
    const deviceInstanceId = resolveDeviceInstanceId(session.userId)?.trim() || undefined
    if (request.action === 'context') {
      return {
        environment: this.runtime.config.environment,
        userId: session.userId,
        clientId,
        ...(deviceInstanceId ? { deviceInstanceId } : {}),
        status: 200,
        data: {},
      }
    }

    const cleanPath = request.path.trim()
    if (!ALLOWED_SYSTEM_ACCOUNT_PATH_RE.test(cleanPath) || cleanPath.includes('..')) {
      throw new ArkmePluginError('system-account-invalid-path', '非法的账号设备接口路径', false, 400)
    }
    const env = this.runtime.config.environment
    const baseUrl = (
      request.target === 'auth'
        ? this.runtime.config.authBaseUrl
        : request.target === 'openapi'
          ? (this.runtime.config.openApiBaseUrl?.trim() || (env === 'prod' ? 'https://openapi.jotmo.cc' : 'https://jotmo-openapi.senguo.me'))
          : (this.runtime.config.pushBaseUrl?.trim() || (env === 'prod' ? 'https://push.jotmo.cc' : 'https://jotmo-push.senguo.me'))
    ).replace(/\/+$/, '')
    const url = `${baseUrl}${cleanPath}`
    const timeoutMs = Math.max(2_000, Math.min(20_000, request.timeoutMs ?? 10_000))
    const payloadJson = JSON.stringify(request.body ?? {})

    const executeOnce = async (accessToken: string, userId: number) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      }
      if (request.includeDeviceInstance) {
        const inst = resolveDeviceInstanceId(userId)?.trim()
        if (inst) {
          headers['X-Jotmo-Device-Instance'] = inst
          headers['X-Jotmo-Expected-User-Id'] = String(userId)
        }
      }
      const timeoutSignal = AbortSignal.timeout(timeoutMs)
      const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
      return await this.runtime.fetchImpl(url, {
        method: 'POST',
        headers,
        body: payloadJson,
        signal: combinedSignal,
      })
    }

    let response = await executeOnce(session.accessToken, session.userId)
    if (response.status === 401) {
      await response.body?.cancel().catch(() => undefined)
      session = await this.runtime.refreshAccessToken(session, signal)
      if (request.expectedUserId !== undefined && request.expectedUserId > 0 && session.userId !== request.expectedUserId) {
        throw new ArkmePluginError('login-devices-account-changed', '账号已切换，请重新打开设备管理', false, 409)
      }
      response = await executeOnce(session.accessToken, session.userId)
    }

    const activeAfter = await this.runtime.accountScopedSession().catch(() => undefined)
    if (
      (activeAfter !== undefined && activeAfter.userId !== session.userId) ||
      (request.expectedUserId !== undefined && request.expectedUserId > 0 && activeAfter === undefined)
    ) {
      await response.body?.cancel().catch(() => undefined)
      throw new ArkmePluginError('login-devices-account-changed', '账号已切换，请重新打开设备管理', false, 409)
    }

    const updatedClientId = parseJwtClientId(session.accessToken) || clientId
    const updatedInstanceId = resolveDeviceInstanceId(session.userId)?.trim() || deviceInstanceId

    if (request.rawJson) {
      if (response.status === 204) {
        return {
          environment: env,
          userId: session.userId,
          clientId: updatedClientId,
          ...(updatedInstanceId ? { deviceInstanceId: updatedInstanceId } : {}),
          status: 204,
          data: {},
        }
      }
      const textBody = await response.text().catch(() => '')
      let parsed: unknown = {}
      if (textBody.trim() !== '') {
        try {
          parsed = JSON.parse(textBody)
        } catch {
          if (!response.ok) {
            throw new ArkmePluginError('system-account-http-error', `请求失败（HTTP ${response.status}）`, response.status >= 500, response.status)
          }
          throw new ArkmePluginError('system-account-invalid-json', '服务返回了无法解析的数据', false, 502)
        }
      }
      if (!response.ok) {
        const msg = parsed && typeof parsed === 'object' && typeof (parsed as Record<string, unknown>).message === 'string'
          ? String((parsed as Record<string, unknown>).message)
          : `请求失败（HTTP ${response.status}）`
        throw new ArkmePluginError('system-account-http-error', msg, response.status >= 500, response.status)
      }
      const dataObj = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {}
      return {
        environment: env,
        userId: session.userId,
        clientId: updatedClientId,
        ...(updatedInstanceId ? { deviceInstanceId: updatedInstanceId } : {}),
        status: response.status,
        data: dataObj,
      }
    }

    const textBody = await response.text().catch(() => '')
    let parsed: Record<string, unknown> = {}
    if (textBody.trim() !== '') {
      try {
        const raw = JSON.parse(textBody) as unknown
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          parsed = raw as Record<string, unknown>
        }
      } catch {
        throw new ArkmePluginError('system-account-invalid-json', `服务响应异常（HTTP ${response.status}）`, response.status >= 500, response.status || 502)
      }
    }
    const envelopeCode = typeof parsed.code === 'number' ? parsed.code : undefined
    const envelopeMessage = typeof parsed.message === 'string' && parsed.message.trim() !== ''
      ? parsed.message.trim()
      : typeof parsed.msg === 'string' && parsed.msg.trim() !== ''
        ? parsed.msg.trim()
        : undefined
    const success = response.ok && (envelopeCode === undefined || envelopeCode === 200 || envelopeCode === 0)
    if (!success) {
      const status = !response.ok ? response.status : (envelopeCode === 409 ? 409 : envelopeCode === 404 ? 404 : envelopeCode === 403 ? 403 : 400)
      throw new ArkmePluginError(
        status === 409 ? 'system-account-conflict' : 'system-account-upstream-error',
        envelopeMessage ?? `操作失败（HTTP ${status}）`,
        status >= 500,
        status,
      )
    }
    const dataField = parsed.data
    const dataObj = dataField && typeof dataField === 'object' && !Array.isArray(dataField)
      ? dataField as Record<string, unknown>
      : parsed
    return {
      environment: env,
      userId: session.userId,
      clientId: updatedClientId,
      ...(updatedInstanceId ? { deviceInstanceId: updatedInstanceId } : {}),
      status: response.status,
      data: dataObj,
    }
  }
}
