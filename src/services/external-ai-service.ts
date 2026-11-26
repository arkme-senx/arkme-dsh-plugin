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
  assertLocalMcpConfigWritable, EXTERNAL_AI_API_KEY_NAMES, parseOwnedKeyRegistryStrict,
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
  private readonly scopeLocks = new Map<string, Promise<void>>()
  private readonly inFlightKeyIds = new Set<string>()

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

  private async withScopeLock<T>(scopeKey: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.scopeLocks.get(scopeKey) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const chained = previous.then(() => gate)
    this.scopeLocks.set(scopeKey, chained)
    await previous
    try {
      return await fn()
    } finally {
      release()
      if (this.scopeLocks.get(scopeKey) === chained) {
        this.scopeLocks.delete(scopeKey)
      }
    }
  }

  private readRegistryStrict(): ExternalAiOwnedKeyRecord[] {
    // Propagates non-ENOENT read errors and malformed JSON so we never overwrite or wipe existing ownership records.
    return parseOwnedKeyRegistryStrict(this.readTextFile(this.registryPath))
  }

  private readRegistryForInspection(): { records: ExternalAiOwnedKeyRecord[]; degraded: boolean } {
    try {
      return { records: this.readRegistryStrict(), degraded: false }
    } catch {
      return { records: [], degraded: true }
    }
  }

  private updateRegistryStrict(mutator: (current: ExternalAiOwnedKeyRecord[]) => ExternalAiOwnedKeyRecord[]): void {
    const current = this.readRegistryStrict()
    const next = mutator(current)
    this.writeTextFileAtomic(this.registryPath, serializeOwnedKeyRegistry(next))
  }

  private updateRegistryBestEffort(mutator: (current: ExternalAiOwnedKeyRecord[]) => ExternalAiOwnedKeyRecord[]): void {
    try {
      // Strictly read and parse before mutating; on read/parse failure skip writing so existing records remain intact.
      const current = this.readRegistryStrict()
      const next = mutator(current)
      this.writeTextFileAtomic(this.registryPath, serializeOwnedKeyRegistry(next))
    } catch {
      // Registry persistence failure must not crash read/best-effort cleanup paths; critical commits use updateRegistryStrict.
    }
  }

  private reconcilePendingLocalCleanups(bound: {
    scope: string
    origin: string
  }): { remaining: Array<{ id: string; target: ExternalAiLocalClientTarget }>; registryDegraded: boolean } {
    const inspected = this.readRegistryForInspection()
    if (inspected.degraded) return { remaining: [], registryDegraded: true }
    const pending = inspected.records.filter(rec =>
      rec.accountScope === bound.scope && rec.openApiOrigin === bound.origin && rec.status === 'pending-local-cleanup')
    if (pending.length === 0) return { remaining: [], registryDegraded: false }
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
      this.updateRegistryBestEffort(current => current.filter(rec => !cleaned.has(rec.keyId)))
    }
    return { remaining, registryDegraded: false }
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
  }): Promise<{ pendingCleanups: Array<{ id: string; target: ExternalAiLocalClientTarget }>; registryDegraded: boolean }> {
    const inspected = this.readRegistryForInspection()
    if (inspected.degraded) return { pendingCleanups: [], registryDegraded: true }
    const pending = inspected.records.filter(rec =>
      rec.accountScope === bound.scope
      && rec.openApiOrigin === bound.origin
      && (rec.status === 'pending-delete' || (rec.status === 'creating' && !this.inFlightKeyIds.has(rec.keyId))))
    if (pending.length === 0) return { pendingCleanups: [], registryDegraded: false }
    const mcpUrl = new URL('/mcp', bound.origin).href
    const removed = new Set<string>()
    const needsLocalCleanup = new Set<string>()
    const pendingCleanups: Array<{ id: string; target: ExternalAiLocalClientTarget }> = []
    for (const rec of pending) {
      if (await this.compensateDeleteKey(rec.keyId, bound)) {
        // After deleting the orphaned server key, also clean up any matching local config written before a crash/rollback.
        try {
          const configPath = this.resolveConfigPath(rec.target)
          const updated = planLocalMcpConfigRemoval(this.readTextFile(configPath), rec.target, mcpUrl, rec.keyId)
          if (updated !== null) this.writeTextFileAtomic(configPath, updated)
          removed.add(rec.keyId)
        } catch {
          needsLocalCleanup.add(rec.keyId)
          pendingCleanups.push({ id: `apikey:${rec.keyId}`, target: rec.target })
        }
      }
    }
    if (removed.size > 0 || needsLocalCleanup.size > 0) {
      // Re-read fresh registry strictly so concurrent writes or corrupt files are never clobbered.
      this.updateRegistryBestEffort(current => current
        .filter(rec => !removed.has(rec.keyId))
        .map(rec => needsLocalCleanup.has(rec.keyId) ? { ...rec, status: 'pending-local-cleanup' as const } : rec))
    }
    return { pendingCleanups, registryDegraded: false }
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

    const scopeKey = `${bound.scope}|${bound.origin}`
    return await this.withScopeLock(scopeKey, async () => {
      const deletedReconcile = await this.reconcilePendingDeletes(bound)
      const localReconcile = this.reconcilePendingLocalCleanups(bound)
      const inspected = this.readRegistryForInspection()
      const registryDegraded = deletedReconcile.registryDegraded || localReconcile.registryDegraded || inspected.degraded
      const pendingLocalCleanups = [...new Map(
        [...deletedReconcile.pendingCleanups, ...localReconcile.remaining].map(item => [item.id, item]),
      ).values()]

      const ownedActiveIds = new Set(
        inspected.records
          .filter(rec => rec.accountScope === bound.scope && rec.openApiOrigin === bound.origin && rec.status === 'active')
          .map(rec => rec.keyId),
      )
      if (ownedActiveIds.size === 0) {
        return {
          ...page,
          ...(registryDegraded ? { apiKeyLoadFailed: true } : {}),
          ...(pendingLocalCleanups.length > 0 ? { pendingLocalCleanups } : {}),
        }
      }

      let apiKeyGrants: ExternalAiGrant[] = []
      let apiKeyLoadFailed = registryDegraded
      const extraPendingCleanups: Array<{ id: string; target: ExternalAiLocalClientTarget }> = []
      try {
        const paginated = await this.listOwnedApiKeyGrantsPaginated(bound, ownedActiveIds, signal)
        apiKeyGrants = paginated.grants
        if (paginated.complete) {
          // Keys deleted externally (e.g. from /console) must clean up their matching local config BEFORE
          // dropping ownership; if local cleanup fails, preserve pending-local-cleanup so reconnect/retry stays unblocked.
          const liveIds = new Set(apiKeyGrants.map(grant => grant.id.slice('apikey:'.length)))
          const latest = this.readRegistryForInspection()
          if (latest.degraded) {
            apiKeyLoadFailed = true
          } else {
            const vanished = latest.records.filter(rec =>
              rec.accountScope === bound.scope
              && rec.openApiOrigin === bound.origin
              && rec.status === 'active'
              && !liveIds.has(rec.keyId))
            if (vanished.length > 0) {
              const mcpUrl = new URL('/mcp', bound.origin).href
              const cleanedIds = new Set<string>()
              const failedCleanupIds = new Set<string>()
              for (const rec of vanished) {
                try {
                  const configPath = this.resolveConfigPath(rec.target)
                  const updated = planLocalMcpConfigRemoval(this.readTextFile(configPath), rec.target, mcpUrl, rec.keyId)
                  if (updated !== null) this.writeTextFileAtomic(configPath, updated)
                  cleanedIds.add(rec.keyId)
                } catch {
                  failedCleanupIds.add(rec.keyId)
                  extraPendingCleanups.push({ id: `apikey:${rec.keyId}`, target: rec.target })
                }
              }
              this.updateRegistryBestEffort(current => current
                .filter(rec => !cleanedIds.has(rec.keyId))
                .map(rec => failedCleanupIds.has(rec.keyId) ? { ...rec, status: 'pending-local-cleanup' as const } : rec))
            }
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
      const allPendingCleanups = [...new Map(
        [...pendingLocalCleanups, ...extraPendingCleanups].map(item => [item.id, item]),
      ).values()]
      return {
        ...page,
        grants: merged,
        ...(apiKeyGrants.length > 0 ? { apiKeyManageUrl: new URL('/console', bound.origin).href } : {}),
        ...(apiKeyLoadFailed ? { apiKeyLoadFailed: true } : {}),
        ...(allPendingCleanups.length > 0 ? { pendingLocalCleanups: allPendingCleanups } : {}),
      }
    })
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

    const scopeKey = `${bound.scope}|${bound.origin}`
    return await this.withScopeLock(scopeKey, async () => {
      // Strictly verify ownership in the local registry BEFORE issuing any server delete or touching local configs.
      const matchedRecord = this.readRegistryStrict().find(rec =>
        rec.keyId === parsed.keyId
        && rec.accountScope === bound.scope
        && rec.openApiOrigin === bound.origin
        && (rec.status === 'active' || rec.status === 'pending-local-cleanup'))
      if (!matchedRecord) {
        throw new ArkmePluginError(
          'external-ai-not-owned',
          '该密钥不属于当前即我客户端管理的专属连接，请在开发者控制台手动管理',
          false,
          403,
        )
      }

      if (matchedRecord.status === 'active') {
        const response = await this.openApiPostWithSession(
          '/api/v1/platform/api-key/delete',
          200,
          { key_id: parsed.keyId },
          bound,
          signal,
        )
        await parseExternalAiApiKeyDeleteResult(response)
      }

      const mcpUrl = new URL('/mcp', bound.origin).href
      try {
        const configPath = this.resolveConfigPath(matchedRecord.target)
        const updated = planLocalMcpConfigRemoval(this.readTextFile(configPath), matchedRecord.target, mcpUrl, parsed.keyId)
        if (updated !== null) this.writeTextFileAtomic(configPath, updated)
      } catch {
        this.updateRegistryBestEffort(current => current.map(rec =>
          rec.keyId === parsed.keyId ? { ...rec, status: 'pending-local-cleanup' as const } : rec))
        return {
          revoked: true,
          localCleanupFailed: true,
          cleanupTarget: matchedRecord.target,
        }
      }

      this.updateRegistryBestEffort(current => current.filter(rec => rec.keyId !== parsed.keyId))
      return { revoked: true }
    })
  }

  async connectLocalClient(
    expectedAccountScope: string,
    target: ExternalAiLocalClientTarget,
    signal?: AbortSignal,
  ): Promise<{ grant: ExternalAiGrant }> {
    const bound = await this.resolveBoundSession(expectedAccountScope, signal)
    const scopeKey = `${bound.scope}|${bound.origin}`
    return await this.withScopeLock(scopeKey, async () => {
      await this.assertSessionUnchanged(bound.initialUserId, bound.initialRefreshToken)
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
      if (signal?.aborted) {
        throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权已取消，请重试', true, 499)
      }

      const keyName = EXTERNAL_AI_API_KEY_NAMES[target]
      // Once dispatched, decouple key creation from browser HTTP disconnect (`signal`) so the Host still reads
      // created.keyId under its own bounded timeout and can reliably journal or roll back if the UI closed mid-flight.
      const response = await this.openApiPostWithSession(
        '/api/v1/platform/api-key/create',
        200,
        { name: keyName },
        bound,
        undefined,
        false,
      )
      const created = await parseExternalAiApiKeyCreateResult(response, keyName)
      this.inFlightKeyIds.add(created.keyId)

      const rollbackCreatedKey = async (localConfigStillContainsKey: boolean) => {
        const deleted = await this.compensateDeleteKey(created.keyId, bound)
        this.updateRegistryBestEffort(current => {
          const without = current.filter(rec => rec.keyId !== created.keyId)
          if (!deleted) {
            without.push({
              keyId: created.keyId,
              target,
              accountScope: bound.scope,
              openApiOrigin: bound.origin,
              createdAt: created.grant.approvedAt,
              status: 'pending-delete',
            })
          } else if (localConfigStillContainsKey) {
            // Server key was revoked, but local revert failed: retain pending-local-cleanup so reconnect/reconcile cleans it.
            without.push({
              keyId: created.keyId,
              target,
              accountScope: bound.scope,
              openApiOrigin: bound.origin,
              createdAt: created.grant.approvedAt,
              status: 'pending-local-cleanup',
            })
          }
          return without
        })
      }

      let previousKeyId: string | undefined
      let previousRawConfig: string | null = null
      let wroteLocalConfig = false
      try {
        // Journal the minted key as 'creating' BEFORE touching the client config so crashes or unwritable
        // registry storage never leave an untracked server key.
        this.updateRegistryStrict(current => [
          ...current.filter(rec => rec.keyId !== created.keyId),
          {
            keyId: created.keyId,
            target,
            accountScope: bound.scope,
            openApiOrigin: bound.origin,
            createdAt: created.grant.approvedAt,
            status: 'creating' as const,
          },
        ])

        if (signal?.aborted) {
          throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权已取消，请重试', true, 499)
        }
        // Re-verify active session & refreshToken right before touching disk so mid-flight account switch never leaks credentials.
        await this.assertSessionUnchanged(bound.initialUserId, bound.initialRefreshToken)
        previousRawConfig = this.readTextFile(configPath)
        const planned = planLocalMcpConfigWrite(previousRawConfig, target, mcpUrl, created.apiKey, ownedForTarget)
        previousKeyId = planned.previousKeyId
        this.writeTextFileAtomic(configPath, planned.content)
        wroteLocalConfig = true

        // Strictly persist 'active' state — NEVER return connection success if ownership commit fails.
        this.updateRegistryStrict(current => [
          ...current.filter(rec => rec.keyId !== created.keyId),
          {
            keyId: created.keyId,
            target,
            accountScope: bound.scope,
            openApiOrigin: bound.origin,
            createdAt: created.grant.approvedAt,
            status: 'active' as const,
          },
        ])
      } catch (error) {
        let localConfigStillContainsKey = false
        if (wroteLocalConfig) {
          try {
            if (previousRawConfig !== null) {
              this.writeTextFileAtomic(configPath, previousRawConfig)
            } else {
              const reverted = planLocalMcpConfigRemoval(this.readTextFile(configPath), target, mcpUrl, created.keyId)
              if (reverted !== null) this.writeTextFileAtomic(configPath, reverted)
            }
          } catch {
            localConfigStillContainsKey = true
          }
        }
        await rollbackCreatedKey(localConfigStillContainsKey)
        throw error
      } finally {
        this.inFlightKeyIds.delete(created.keyId)
      }

      if (previousKeyId && previousKeyId !== created.keyId) {
        const prevRec = this.readRegistryForInspection().records.find(rec => rec.keyId === previousKeyId)
        if (prevRec?.status === 'pending-local-cleanup') {
          // Already revoked on the server earlier; overwriting the local config finished its local cleanup.
          this.updateRegistryBestEffort(current => current.filter(rec => rec.keyId !== previousKeyId))
        } else {
          const deletedOld = await this.compensateDeleteKey(previousKeyId, bound)
          this.updateRegistryBestEffort(current => deletedOld
            ? current.filter(rec => rec.keyId !== previousKeyId)
            : current.map(rec => rec.keyId === previousKeyId ? { ...rec, status: 'pending-delete' as const } : rec))
        }
      }

      return { grant: created.grant }
    })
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
