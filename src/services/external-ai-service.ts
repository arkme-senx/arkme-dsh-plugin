import type { ArkmeAccountSessionOwner } from '../account-session-owner.js'
import { retryAfterMillis } from '../http-retry-after.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import { managedAccessTokenExpiresWithin } from '../managed-access-credential.js'
import {
  assertExternalAiGrantId, assertExternalAiLoopbackCallbackPrefix, assertExternalAiOAuthScope,
  parseExternalAiApiKeyCreateResult, parseExternalAiApiKeyDeleteResult, parseExternalAiApiKeyGrantsPage,
  parseExternalAiGrantPage, parseExternalAiOAuthDecisionRedirect, parseExternalAiPendingOAuthRequest,
  parseExternalAiRevocableId, type ExternalAiGrant, type ExternalAiGrantPage,
  type ExternalAiOAuthDecisionResult, type ExternalAiPendingOAuthRequest, type ExternalAiRevokeResult,
} from '../external-ai.js'
import {
  assertLocalMcpConfigWritable, EXTERNAL_AI_API_KEY_NAMES, parseOwnedKeyRegistry,
  planLocalMcpConfigRemoval, planLocalMcpConfigWrite, readLocalTextFile,
  resolveLocalMcpConfigPath, resolveOwnedKeyRegistryPath, serializeOwnedKeyRegistry,
  writeLocalTextFileAtomic, type ExternalAiLocalClientTarget, type ExternalAiOwnedKeyRecord,
} from '../external-ai-local-config.js'
import { ArkmePluginError, type FetchLike, type ServiceRuntime } from './service.js'

const MAX_API_KEY_LIST_PAGES = 10
const COMPENSATION_TIMEOUT_MS = 8_000
const LOOPBACK_CALLBACK_TIMEOUT_MS = 8_000

export interface ExternalAiServiceDeps {
  readTextFile?: (filePath: string) => string | null
  writeTextFileAtomic?: (filePath: string, content: string) => void
  resolveConfigPath?: (target: ExternalAiLocalClientTarget) => string
  registryPath?: string
}

export class ExternalAiService {
  private readonly readTextFile: (filePath: string) => string | null
  private readonly writeTextFileAtomic: (filePath: string, content: string) => void
  private readonly resolveConfigPath: (target: ExternalAiLocalClientTarget) => string
  private readonly registryPath: string

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly accountScope: ArkmeAccountSessionOwner,
    private readonly fetchImpl: FetchLike,
    deps: ExternalAiServiceDeps = {},
  ) {
    this.readTextFile = deps.readTextFile ?? readLocalTextFile
    this.writeTextFileAtomic = deps.writeTextFileAtomic ?? writeLocalTextFileAtomic
    this.resolveConfigPath = deps.resolveConfigPath ?? (target => resolveLocalMcpConfigPath(target))
    this.registryPath = deps.registryPath ?? resolveOwnedKeyRegistryPath(runtime.config.fileStateDirectory)
  }

  private readRegistrySafe(): ExternalAiOwnedKeyRecord[] {
    try {
      return parseOwnedKeyRegistry(this.readTextFile(this.registryPath))
    } catch {
      return []
    }
  }

  private readRegistryStrict(): ExternalAiOwnedKeyRecord[] {
    // Propagates non-ENOENT read errors so we never overwrite or lose existing ownership records on I/O failure.
    const raw = this.readTextFile(this.registryPath)
    if (raw === null || raw.trim() === '') return []
    return parseOwnedKeyRegistry(raw)
  }

  private saveRegistryStrict(records: readonly ExternalAiOwnedKeyRecord[]): void {
    this.writeTextFileAtomic(this.registryPath, serializeOwnedKeyRegistry(records))
  }

  private saveRegistryBestEffort(records: readonly ExternalAiOwnedKeyRecord[]): void {
    try {
      this.writeTextFileAtomic(this.registryPath, serializeOwnedKeyRegistry(records))
    } catch {
      // Registry persistence failure must not crash read paths; callers handle critical failures explicitly.
    }
  }

  private ownedKeyIdsForScope(
    accountScope: string,
    openApiOrigin: string,
    target?: ExternalAiLocalClientTarget,
    includePendingCleanup = false,
  ): Set<string> {
    const records = this.readRegistrySafe()
    return new Set(
      records
        .filter(rec => rec.accountScope === accountScope
          && rec.openApiOrigin === openApiOrigin
          && (rec.status === 'active' || (includePendingCleanup && rec.status === 'pending-local-cleanup'))
          && (target === undefined || rec.target === target))
        .map(rec => rec.keyId),
    )
  }

  private reconcilePendingLocalCleanups(bound: {
    scope: string
    origin: string
  }): Array<{ id: string; target: ExternalAiLocalClientTarget }> {
    const records = this.readRegistrySafe()
    const pending = records.filter(rec =>
      rec.accountScope === bound.scope && rec.openApiOrigin === bound.origin && rec.status === 'pending-local-cleanup')
    if (pending.length === 0) return []
    const mcpUrl = new URL('/mcp', bound.origin).href
    const cleaned = new Set<string>()
    const remaining: Array<{ id: string; target: ExternalAiLocalClientTarget }> = []
    for (const rec of pending) {
      try {
        const configPath = this.resolveConfigPath(rec.target)
        const updated = planLocalMcpConfigRemoval(this.readTextFile(configPath), rec.target, mcpUrl, rec.keyId)
        if (updated !== null) this.writeTextFileAtomic(configPath, updated)
        cleaned.add(rec.keyId)
      } catch {
        remaining.push({ id: `apikey:${rec.keyId}`, target: rec.target })
      }
    }
    if (cleaned.size > 0) {
      this.saveRegistryBestEffort(records.filter(rec => !cleaned.has(rec.keyId)))
    }
    return remaining
  }

  private async resolveBoundSession(expectedScope?: string, signal?: AbortSignal): Promise<{
    session: ArkmeSessionCredentials
    initialUserId: number
    initialRefreshToken: string
    scope: string
    origin: string
  }> {
    const initial = await this.runtime.requireSession()
    const scope = `${this.runtime.config.environment}:${initial.userId}`
    const changed = () => new ArkmePluginError('external-ai-account-changed', '即我账号已变化，请重新打开外部 AI', false, 409)
    if (expectedScope !== undefined && expectedScope !== scope) throw changed()
    const origin = this.runtime.config.openApiBaseUrl
    if (!origin) throw new ArkmePluginError('external-ai-unavailable', '当前环境未配置外部 AI', false, 503)
    const session = managedAccessTokenExpiresWithin(initial.accessToken, 60_000)
      ? await this.runtime.refreshAccessToken(initial, signal) : initial
    if (session.userId !== initial.userId || this.accountScope.readyAccountUserId() !== initial.userId) throw changed()
    return {
      session,
      initialUserId: initial.userId,
      initialRefreshToken: initial.refreshToken,
      scope,
      origin: new URL(origin).origin,
    }
  }

  private async assertSessionUnchanged(expectedUserId: number, expectedRefreshToken: string): Promise<void> {
    const changed = () => new ArkmePluginError('external-ai-account-changed', '即我账号已变化，请重新打开外部 AI', false, 409)
    if (this.accountScope.readyAccountUserId() !== expectedUserId) throw changed()
    const current = await this.runtime.requireSession()
    if (current.userId !== expectedUserId || current.refreshToken !== expectedRefreshToken) throw changed()
  }

  private async openApiPostWithSession(
    endpointPath:
      | '/oauth/grants/list'
      | '/oauth/grants/revoke'
      | '/oauth/request'
      | '/oauth/decision'
      | '/api/v1/platform/api-key/create'
      | '/api/v1/platform/api-key/list'
      | '/api/v1/platform/api-key/delete',
    expectedStatus: 200 | 204,
    body: Record<string, string | boolean | number>,
    bound: { session: ArkmeSessionCredentials; initialUserId: number; origin: string },
    signal?: AbortSignal,
    verifyCurrentAccountAfter = true,
  ): Promise<Response> {
    const timeout = AbortSignal.timeout(this.runtime.config.requestTimeoutMs)
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    let response: Response
    try {
      response = await this.fetchImpl(new URL(endpointPath, bound.origin).href, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bound.session.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: requestSignal,
      })
    } catch {
      throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权暂时不可用，请重试', true, 502)
    }
    if (verifyCurrentAccountAfter && this.accountScope.readyAccountUserId() !== bound.initialUserId) {
      await response.body?.cancel().catch(() => undefined)
      throw new ArkmePluginError('external-ai-account-changed', '即我账号已变化，请重新打开外部 AI', false, 409)
    }
    if (response.status !== expectedStatus) {
      if (response.status === 429) {
        const retryMs = retryAfterMillis(response.headers.get('retry-after'))
        await response.body?.cancel().catch(() => undefined)
        throw new ArkmePluginError('external-ai-rate-limited', '请求过于频繁，请稍后再试', true, 429, {
          ...(retryMs !== undefined ? { retryAfterMillis: retryMs } : {}),
          retryScope: 'route',
          upstreamStatus: 429,
        })
      }
      const isConsentEndpoint = endpointPath === '/oauth/request' || endpointPath === '/oauth/decision'
      if (isConsentEndpoint && response.status === 400) {
        await response.body?.cancel().catch(() => undefined)
        throw new ArkmePluginError('external-ai-oauth-expired', '授权请求已过期或失效，请重新发起连接', false, 400)
      }
      if (endpointPath === '/oauth/decision' && response.status === 403) {
        let errorCode = ''
        try {
          const text = await response.text()
          errorCode = String((JSON.parse(text) as { error?: unknown }).error ?? '')
        } catch {
          errorCode = ''
        }
        if (errorCode === 'access_denied') {
          throw new ArkmePluginError('external-ai-account-inactive', '当前即我账号状态不可用，无法完成授权', false, 403)
        }
      } else {
        await response.body?.cancel().catch(() => undefined)
      }
      const unauthorized = response.status === 401 || response.status === 403
      throw new ArkmePluginError(
        unauthorized ? 'external-ai-login-required' : 'external-ai-unavailable',
        unauthorized ? '登录已失效，请重新登录即我' : '外部 AI 授权暂时不可用，请刷新重试',
        !unauthorized,
        unauthorized ? 401 : 502,
      )
    }
    return response
  }

  private async compensateDeleteKey(
    keyId: string,
    bound: { session: ArkmeSessionCredentials; initialUserId: number; origin: string },
  ): Promise<boolean> {
    try {
      const response = await this.openApiPostWithSession(
        '/api/v1/platform/api-key/delete',
        200,
        { key_id: keyId },
        bound,
        AbortSignal.timeout(COMPENSATION_TIMEOUT_MS),
        false,
      )
      await parseExternalAiApiKeyDeleteResult(response)
      return true
    } catch {
      return false
    }
  }

  private async reconcilePendingDeletes(bound: {
    session: ArkmeSessionCredentials
    initialUserId: number
    scope: string
    origin: string
  }): Promise<void> {
    const records = this.readRegistrySafe()
    const pending = records.filter(rec =>
      rec.accountScope === bound.scope && rec.openApiOrigin === bound.origin && rec.status === 'pending-delete')
    if (pending.length === 0) return
    const removed = new Set<string>()
    for (const rec of pending) {
      if (await this.compensateDeleteKey(rec.keyId, bound)) {
        removed.add(rec.keyId)
      }
    }
    if (removed.size > 0) {
      this.saveRegistryBestEffort(records.filter(rec => !removed.has(rec.keyId)))
    }
  }

  async listGrants(
    expectedAccountScope?: string,
    after = '',
    signal?: AbortSignal,
    options: { oauthOnly?: boolean } = {},
  ): Promise<ExternalAiGrantPage> {
    if (after !== '') assertExternalAiGrantId(after)
    const bound = await this.resolveBoundSession(expectedAccountScope, signal)
    const oauthResponse = await this.openApiPostWithSession('/oauth/grants/list', 200, { after }, bound, signal)
    const page = await parseExternalAiGrantPage(oauthResponse, new URL('/oauth/connections', bound.origin).href)

    // OAuth watch polling explicitly requests oauthOnly to avoid doubling shared OpenAPI control-plane rate-limit usage.
    if (after !== '' || options.oauthOnly === true) {
      return page
    }

    await this.reconcilePendingDeletes(bound)
    const pendingLocalCleanups = this.reconcilePendingLocalCleanups(bound)
    const ownedActiveIds = this.ownedKeyIdsForScope(bound.scope, bound.origin)
    if (ownedActiveIds.size === 0) {
      return pendingLocalCleanups.length > 0 ? { ...page, pendingLocalCleanups } : page
    }

    let apiKeyGrants: ExternalAiGrant[] = []
    let apiKeyLoadFailed = false
    try {
      const paginated = await this.listOwnedApiKeyGrantsPaginated(bound, ownedActiveIds, signal)
      apiKeyGrants = paginated.grants
      if (paginated.complete) {
        // Prune registry entries only when the full server list was traversed so capped pages never drop live keys.
        const liveIds = new Set(apiKeyGrants.map(grant => grant.id.slice('apikey:'.length)))
        const currentRegistry = this.readRegistrySafe()
        const pruned = currentRegistry.filter(rec => !(
          rec.accountScope === bound.scope
          && rec.openApiOrigin === bound.origin
          && rec.status === 'active'
          && !liveIds.has(rec.keyId)
        ))
        if (pruned.length !== currentRegistry.length) {
          this.saveRegistryBestEffort(pruned)
        }
      } else {
        apiKeyLoadFailed = true
      }
    } catch (error) {
      if (error instanceof ArkmePluginError && (error.code === 'external-ai-account-changed' || error.code === 'external-ai-login-required')) {
        throw error
      }
      apiKeyLoadFailed = true
    }

    const merged = apiKeyGrants.length > 0
      ? [...new Map([...page.grants, ...apiKeyGrants].map(grant => [grant.id, grant])).values()]
      : page.grants
    return {
      ...page,
      grants: merged,
      ...(apiKeyGrants.length > 0 ? { apiKeyManageUrl: new URL('/console', bound.origin).href } : {}),
      ...(apiKeyLoadFailed ? { apiKeyLoadFailed: true } : {}),
      ...(pendingLocalCleanups.length > 0 ? { pendingLocalCleanups } : {}),
    }
  }

  private async listOwnedApiKeyGrantsPaginated(
    bound: { session: ArkmeSessionCredentials; initialUserId: number; origin: string },
    ownedActiveIds: ReadonlySet<string>,
    signal?: AbortSignal,
  ): Promise<{ grants: ExternalAiGrant[]; complete: boolean }> {
    const found: ExternalAiGrant[] = []
    const seenCursors = new Set<string>()
    let cursor = ''
    let complete = false
    for (let pageIndex = 0; pageIndex < MAX_API_KEY_LIST_PAGES; pageIndex++) {
      const response = await this.openApiPostWithSession(
        '/api/v1/platform/api-key/list',
        200,
        { cursor, limit: 100 },
        bound,
        signal,
      )
      const parsed = await parseExternalAiApiKeyGrantsPage(response, ownedActiveIds)
      found.push(...parsed.grants)
      if (found.length >= ownedActiveIds.size || parsed.nextCursor === '') {
        complete = true
        break
      }
      if (seenCursors.has(parsed.nextCursor)) {
        break
      }
      seenCursors.add(parsed.nextCursor)
      cursor = parsed.nextCursor
    }
    return { grants: found, complete }
  }

  async revokeGrant(
    expectedAccountScope: string,
    id: string,
    signal?: AbortSignal,
  ): Promise<ExternalAiRevokeResult> {
    const parsed = parseExternalAiRevocableId(id)
    const bound = await this.resolveBoundSession(expectedAccountScope, signal)
    if (parsed.kind === 'oauth') {
      await this.openApiPostWithSession('/oauth/grants/revoke', 204, { id: parsed.id }, bound, signal)
      return { revoked: true }
    }

    const response = await this.openApiPostWithSession(
      '/api/v1/platform/api-key/delete',
      200,
      { key_id: parsed.keyId },
      bound,
      signal,
    )
    await parseExternalAiApiKeyDeleteResult(response)

    const mcpUrl = new URL('/mcp', bound.origin).href
    const records = this.readRegistrySafe()
    const matchedRecord = records.find(rec => rec.keyId === parsed.keyId && rec.accountScope === bound.scope && rec.openApiOrigin === bound.origin)
    const targets: readonly ExternalAiLocalClientTarget[] = matchedRecord ? [matchedRecord.target] : ['claude-code', 'antigravity']

    let localCleanupFailed = false
    let failedTarget: ExternalAiLocalClientTarget | undefined
    for (const target of targets) {
      try {
        const configPath = this.resolveConfigPath(target)
        const updated = planLocalMcpConfigRemoval(this.readTextFile(configPath), target, mcpUrl, parsed.keyId)
        if (updated !== null) this.writeTextFileAtomic(configPath, updated)
      } catch {
        localCleanupFailed = true
        failedTarget = target
      }
    }

    if (localCleanupFailed) {
      const nextRecords = records.map(rec => rec.keyId === parsed.keyId ? { ...rec, status: 'pending-local-cleanup' as const } : rec)
      this.saveRegistryBestEffort(nextRecords)
      return {
        revoked: true,
        localCleanupFailed: true,
        ...(failedTarget ? { cleanupTarget: failedTarget } : {}),
      }
    }

    this.saveRegistryBestEffort(records.filter(rec => rec.keyId !== parsed.keyId))
    return { revoked: true }
  }

  async connectLocalClient(
    expectedAccountScope: string,
    target: ExternalAiLocalClientTarget,
    signal?: AbortSignal,
  ): Promise<{ grant: ExternalAiGrant }> {
    const bound = await this.resolveBoundSession(expectedAccountScope, signal)
    const mcpUrl = new URL('/mcp', bound.origin).href
    const configPath = this.resolveConfigPath(target)
    // Reconcile any previously failed local cleanups and read registry strictly before creating any server key.
    this.reconcilePendingLocalCleanups(bound)
    const initialRegistry = this.readRegistryStrict()
    const ownedForTarget = new Set(
      initialRegistry
        .filter(rec => rec.accountScope === bound.scope
          && rec.openApiOrigin === bound.origin
          && rec.target === target
          && (rec.status === 'active' || rec.status === 'pending-local-cleanup'))
        .map(rec => rec.keyId),
    )

    // Pre-validate local config before creating any server API key.
    assertLocalMcpConfigWritable(this.readTextFile(configPath), target, mcpUrl, ownedForTarget)

    const keyName = EXTERNAL_AI_API_KEY_NAMES[target]
    const response = await this.openApiPostWithSession(
      '/api/v1/platform/api-key/create',
      200,
      { name: keyName },
      bound,
      signal,
    )
    const created = await parseExternalAiApiKeyCreateResult(response, keyName)

    const rollbackCreatedKey = async () => {
      const deleted = await this.compensateDeleteKey(created.keyId, bound)
      const existing = this.readRegistrySafe().filter(rec => rec.keyId !== created.keyId)
      if (!deleted) {
        existing.push({
          keyId: created.keyId,
          target,
          accountScope: bound.scope,
          openApiOrigin: bound.origin,
          createdAt: created.grant.approvedAt,
          status: 'pending-delete',
        })
      }
      this.saveRegistryBestEffort(existing)
    }

    let previousKeyId: string | undefined
    try {
      // Journal the minted key as pending-delete BEFORE touching the client config so crashes or unwritable
      // registry storage never leave an untracked server key.
      const journaled = this.readRegistryStrict().filter(rec => rec.keyId !== created.keyId)
      journaled.push({
        keyId: created.keyId,
        target,
        accountScope: bound.scope,
        openApiOrigin: bound.origin,
        createdAt: created.grant.approvedAt,
        status: 'pending-delete',
      })
      this.saveRegistryStrict(journaled)

      // Re-verify active session & refreshToken right before touching disk so mid-flight account switch never leaks credentials.
      await this.assertSessionUnchanged(bound.initialUserId, bound.initialRefreshToken)
      const latestRaw = this.readTextFile(configPath)
      const planned = planLocalMcpConfigWrite(latestRaw, target, mcpUrl, created.apiKey, ownedForTarget)
      previousKeyId = planned.previousKeyId
      this.writeTextFileAtomic(configPath, planned.content)
    } catch (error) {
      await rollbackCreatedKey()
      throw error
    }

    const updatedRegistry = this.readRegistrySafe().filter(rec => rec.keyId !== created.keyId)
    updatedRegistry.push({
      keyId: created.keyId,
      target,
      accountScope: bound.scope,
      openApiOrigin: bound.origin,
      createdAt: created.grant.approvedAt,
      status: 'active',
    })
    this.saveRegistryBestEffort(updatedRegistry)

    if (previousKeyId && previousKeyId !== created.keyId) {
      const prevRec = updatedRegistry.find(rec => rec.keyId === previousKeyId)
      if (prevRec?.status === 'pending-local-cleanup') {
        // Already revoked on the server earlier; overwriting the local config finished its local cleanup.
        this.saveRegistryBestEffort(updatedRegistry.filter(rec => rec.keyId !== previousKeyId))
      } else {
        const deletedOld = await this.compensateDeleteKey(previousKeyId, bound)
        const afterOld = this.readRegistrySafe()
        this.saveRegistryBestEffort(
          deletedOld
            ? afterOld.filter(rec => rec.keyId !== previousKeyId)
            : afterOld.map(rec => rec.keyId === previousKeyId ? { ...rec, status: 'pending-delete' as const } : rec),
        )
      }
    }

    return { grant: created.grant }
  }

  async getPendingOAuthRequest(
    expectedAccountScope: string,
    id: string,
    signal?: AbortSignal,
  ): Promise<ExternalAiPendingOAuthRequest> {
    assertExternalAiGrantId(id)
    const bound = await this.resolveBoundSession(expectedAccountScope, signal)
    const response = await this.openApiPostWithSession('/oauth/request', 200, { id }, bound, signal)
    return await parseExternalAiPendingOAuthRequest(response)
  }

  async decideOAuth(
    expectedAccountScope: string,
    id: string,
    approve: boolean,
    scope: string,
    expectedCallbackPrefix: string,
    signal?: AbortSignal,
  ): Promise<ExternalAiOAuthDecisionResult> {
    assertExternalAiGrantId(id)
    const normalizedScope = assertExternalAiOAuthScope(scope)
    const normalizedPrefix = assertExternalAiLoopbackCallbackPrefix(expectedCallbackPrefix)
    const bound = await this.resolveBoundSession(expectedAccountScope, signal)
    const response = await this.openApiPostWithSession(
      '/oauth/decision',
      200,
      { id, approve, scope: normalizedScope },
      bound,
      signal,
    )
    if (!approve) {
      await response.body?.cancel().catch(() => undefined)
      return { approved: false, callbackDelivered: false }
    }
    // Deliver authorization code strictly from Host over local loopback so the code never enters the browser renderer.
    const redirectHref = await parseExternalAiOAuthDecisionRedirect(response, normalizedPrefix, true)
    let callbackDelivered = false
    try {
      const cbTimeout = AbortSignal.timeout(LOOPBACK_CALLBACK_TIMEOUT_MS)
      const cbSignal = signal ? AbortSignal.any([signal, cbTimeout]) : cbTimeout
      const cbResponse = await this.fetchImpl(redirectHref, { method: 'GET', redirect: 'error', signal: cbSignal })
      await cbResponse.body?.cancel().catch(() => undefined)
      callbackDelivered = cbResponse.status >= 200 && cbResponse.status < 400
    } catch {
      callbackDelivered = false
    }
    return { approved: true, callbackDelivered }
  }
}
