import type { ArkmeAccountSessionOwner } from '../account-session-owner.js'
import { retryAfterMillis } from '../http-retry-after.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import { managedAccessTokenExpiresWithin } from '../managed-access-credential.js'
import {
  assertExternalAiGrantId, assertExternalAiLoopbackCallbackPrefix, assertExternalAiOAuthScope,
  parseExternalAiApiKeyCreateResult, parseExternalAiApiKeyDeleteResult, parseExternalAiApiKeyGrantsPage,
  parseExternalAiGrantPage, parseExternalAiOAuthDecisionRedirect, parseExternalAiPendingOAuthRequest,
  parseExternalAiRevocableId, type ExternalAiGrant, type ExternalAiGrantPage,
  type ExternalAiOAuthDecisionResult, type ExternalAiPendingOAuthRequest, type ExternalAiPendingRevoke,
  type ExternalAiRevokeResult,
} from '../external-ai.js'
import {
  acquireOwnedKeyRegistryLock, assertLocalMcpConfigWritable, deriveTodayOwnedKeyRegistryPath,
  EXTERNAL_AI_API_KEY_NAMES, inspectManagedLocalMcpEntry, isLocalConfigFileTarget, isProcessAlive,
  parseOwnedKeyRegistryStrict, parseTodayOwnedKeyRegistryStrict, planLocalMcpConfigRemoval,
  planLocalMcpConfigWrite, readLocalTextFile, resolveLocalMcpConfigPath, resolveOwnedKeyRegistryPath,
  serializeOwnedKeyRegistry, serializeTodayOwnedKeyRegistry, writeLocalTextFileAtomic,
  writeSystemClipboardText, type ExternalAiLocalClientTarget, type ExternalAiLocalConfigTarget,
  type ExternalAiOwnedKeyRecord, type ExternalAiTodayOwnedKeyRecord,
} from '../external-ai-local-config.js'
import { ArkmePluginError, type FetchLike, type ServiceRuntime } from './service.js'

const MAX_API_KEY_LIST_PAGES = 10
const COMPENSATION_TIMEOUT_MS = 8_000
const AUTO_RECONCILE_MAX_DELETES = 2
const AUTO_RECONCILE_BUDGET_MS = 3_000
const LOOPBACK_CALLBACK_TIMEOUT_MS = 8_000
const CREATING_STALE_MS = 60_000
const TODAY_PROD_OPENAPI_ORIGIN = 'https://openapi.jotmo.cc'

interface ReconcileDeleteBudget {
  remainingAttempts: number
  deadlineMs: number
  signal?: AbortSignal
}

export interface ExternalAiServiceDeps {
  readTextFile?: (filePath: string) => Promise<string | null> | string | null
  writeTextFileAtomic?: (
    filePath: string,
    content: string,
    options?: { beforeCommit?: () => void | Promise<void> },
  ) => Promise<void> | void
  resolveConfigPath?: (target: ExternalAiLocalConfigTarget) => string
  writeClipboardText?: (text: string, signal?: AbortSignal) => Promise<void> | void
  registryPath?: string
  todayRegistryPath?: string
  acquireRegistryLock?: (signal?: AbortSignal) => Promise<() => Promise<void> | void>
  ownerPid?: number
  isPidAlive?: (pid: number) => boolean
  autoReconcileMaxDeletes?: number
  autoReconcileBudgetMs?: number
  now?: () => number
}

export class ExternalAiService {
  private readonly readTextFile: (filePath: string) => Promise<string | null> | string | null
  private readonly writeTextFileAtomic: (
    filePath: string,
    content: string,
    options?: { beforeCommit?: () => void | Promise<void> },
  ) => Promise<void> | void
  private readonly resolveConfigPath: (target: ExternalAiLocalConfigTarget) => string
  private readonly writeClipboardText: (text: string, signal?: AbortSignal) => Promise<void> | void
  private readonly registryPath: string
  private readonly todayRegistryPath: string
  private readonly acquireRegistryLock: ((signal?: AbortSignal) => Promise<() => Promise<void> | void>) | undefined
  private readonly ownerPid: number
  private readonly isPidAlive: (pid: number) => boolean
  private readonly autoReconcileMaxDeletes: number
  private readonly autoReconcileBudgetMs: number
  private readonly now: () => number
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
    this.writeClipboardText = deps.writeClipboardText ?? ((text, signal) => writeSystemClipboardText(text, signal ? { signal } : {}))
    this.registryPath = deps.registryPath ?? resolveOwnedKeyRegistryPath(runtime.config.fileStateDirectory)
    this.todayRegistryPath = deps.todayRegistryPath ?? deriveTodayOwnedKeyRegistryPath(this.registryPath)
    this.ownerPid = deps.ownerPid ?? process.pid
    this.isPidAlive = deps.isPidAlive ?? isProcessAlive
    this.autoReconcileMaxDeletes = Math.max(0, deps.autoReconcileMaxDeletes ?? AUTO_RECONCILE_MAX_DELETES)
    this.autoReconcileBudgetMs = Math.max(0, deps.autoReconcileBudgetMs ?? AUTO_RECONCILE_BUDGET_MS)
    this.now = deps.now ?? (() => Date.now())
    // Use real cross-process lockfile whenever using real filesystem I/O (or when explicitly injected).
    const usesRealFs = deps.readTextFile === undefined && deps.writeTextFileAtomic === undefined
    this.acquireRegistryLock = deps.acquireRegistryLock
      ?? (usesRealFs ? signal => acquireOwnedKeyRegistryLock(this.registryPath, { isPidAlive: this.isPidAlive, ...(signal ? { signal } : {}) }) : undefined)
  }

  private async withScopeLock<T>(scopeKey: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const previous = this.scopeLocks.get(scopeKey) ?? Promise.resolve()
    let releaseLocal!: () => void
    const gate = new Promise<void>(resolve => { releaseLocal = resolve })
    const chained = previous.then(() => gate)
    this.scopeLocks.set(scopeKey, chained)
    await previous
    let releaseCrossProcess: (() => Promise<void> | void) | undefined
    try {
      if (this.acquireRegistryLock) {
        releaseCrossProcess = await this.acquireRegistryLock(signal)
      }
      return await fn()
    } finally {
      await releaseCrossProcess?.()
      releaseLocal()
      if (this.scopeLocks.get(scopeKey) === chained) {
        this.scopeLocks.delete(scopeKey)
      }
    }
  }

  private async readRegistryStrict(): Promise<ExternalAiOwnedKeyRecord[]> {
    // Propagates non-ENOENT read errors and malformed JSON so we never overwrite or wipe existing ownership records.
    return parseOwnedKeyRegistryStrict(await this.readTextFile(this.registryPath))
  }

  private async readRegistryForInspection(): Promise<{ records: ExternalAiOwnedKeyRecord[]; degraded: boolean }> {
    try {
      return { records: await this.readRegistryStrict(), degraded: false }
    } catch {
      return { records: [], degraded: true }
    }
  }

  private async updateRegistryStrict(
    mutator: (current: ExternalAiOwnedKeyRecord[]) => ExternalAiOwnedKeyRecord[],
    options?: { beforeCommit?: () => void | Promise<void> },
  ): Promise<void> {
    const current = await this.readRegistryStrict()
    const next = mutator(current)
    await this.writeTextFileAtomic(this.registryPath, serializeOwnedKeyRegistry(next), options)
  }

  private async updateRegistryBestEffort(mutator: (current: ExternalAiOwnedKeyRecord[]) => ExternalAiOwnedKeyRecord[]): Promise<boolean> {
    try {
      // Strictly read and parse before mutating; on read/parse failure skip writing so existing records remain intact.
      const current = await this.readRegistryStrict()
      const next = mutator(current)
      await this.writeTextFileAtomic(this.registryPath, serializeOwnedKeyRegistry(next))
      return true
    } catch {
      // Registry persistence failure must not crash read/best-effort cleanup paths; critical commits use updateRegistryStrict.
      return false
    }
  }

  private async readTodayRegistryStrict(): Promise<ExternalAiTodayOwnedKeyRecord[]> {
    return parseTodayOwnedKeyRegistryStrict(await this.readTextFile(this.todayRegistryPath))
  }

  private async readTodayRegistryForInspection(): Promise<{ records: ExternalAiTodayOwnedKeyRecord[]; degraded: boolean }> {
    try {
      return { records: await this.readTodayRegistryStrict(), degraded: false }
    } catch {
      return { records: [], degraded: true }
    }
  }

  private async updateTodayRegistryStrict(
    mutator: (current: ExternalAiTodayOwnedKeyRecord[]) => ExternalAiTodayOwnedKeyRecord[],
    options?: { beforeCommit?: () => void | Promise<void> },
  ): Promise<void> {
    const current = await this.readTodayRegistryStrict()
    const next = mutator(current)
    await this.writeTextFileAtomic(this.todayRegistryPath, serializeTodayOwnedKeyRegistry(next), options)
  }

  private async updateTodayRegistryBestEffort(mutator: (current: ExternalAiTodayOwnedKeyRecord[]) => ExternalAiTodayOwnedKeyRecord[]): Promise<boolean> {
    try {
      const current = await this.readTodayRegistryStrict()
      const next = mutator(current)
      await this.writeTextFileAtomic(this.todayRegistryPath, serializeTodayOwnedKeyRegistry(next))
      return true
    } catch {
      // Preserve existing file intact if unreadable or corrupt.
      return false
    }
  }

  private async reconcilePendingLocalCleanups(
    bound: {
      session: ArkmeSessionCredentials
      initialUserId: number
      scope: string
      origin: string
    },
    budget?: ReconcileDeleteBudget,
  ): Promise<{ remaining: Array<{ id: string; target: ExternalAiLocalConfigTarget }>; registryDegraded: boolean }> {
    const inspected = await this.readRegistryForInspection()
    if (inspected.degraded) return { remaining: [], registryDegraded: true }
    const pending = inspected.records.filter(rec =>
      rec.accountScope === bound.scope && rec.openApiOrigin === bound.origin && rec.status === 'pending-local-cleanup')
    if (pending.length === 0) return { remaining: [], registryDegraded: false }
    const mcpUrl = new URL('/mcp', bound.origin).href
    const cleaned = new Set<string>()
    const displacedToDelete = new Set<string>()
    const remaining: Array<{ id: string; target: ExternalAiLocalConfigTarget }> = []
    for (const rec of pending) {
      let newKeyWasInLocalConfig = false
      let configSnapshot: string | null | undefined
      try {
        const configPath = this.resolveConfigPath(rec.target)
        const raw = await this.readTextFile(configPath)
        configSnapshot = raw
        const updated = planLocalMcpConfigRemoval(raw, rec.target, mcpUrl, rec.keyId)
        if (updated !== null) {
          newKeyWasInLocalConfig = true
          await this.writeTextFileAtomic(configPath, updated)
        }
        cleaned.add(rec.keyId)
      } catch {
        remaining.push({ id: `apikey:${rec.keyId}`, target: rec.target })
        continue
      }

      // If this pending-local-cleanup preserved an unresolved replacesKeyId from an unreadable config file,
      // reuse the exact config snapshot read above (no second disk read) to resolve the displaced previous key.
      if (rec.replacesKeyId && rec.replacesKeyId !== rec.keyId) {
        const oldStillPresent = this.localConfigSnapshotContainsKey(configSnapshot, rec.target, mcpUrl, rec.replacesKeyId)
        if (newKeyWasInLocalConfig || oldStillPresent === false) {
          const remainingMs = budget ? budget.deadlineMs - this.now() : 0
          if (budget && !budget.signal?.aborted && budget.remainingAttempts > 0 && remainingMs > 0) {
            budget.remainingAttempts -= 1
            if (await this.compensateDeleteKey(rec.replacesKeyId, bound, { timeoutMs: remainingMs, signal: budget.signal })) {
              cleaned.add(rec.replacesKeyId)
            } else {
              displacedToDelete.add(rec.replacesKeyId)
            }
          } else {
            displacedToDelete.add(rec.replacesKeyId)
          }
        }
      }
    }
    let registryDegraded = false
    if (cleaned.size > 0 || displacedToDelete.size > 0) {
      if (!(await this.updateRegistryBestEffort(current => current
        .filter(rec => !cleaned.has(rec.keyId))
        .map(rec => displacedToDelete.has(rec.keyId) ? { ...rec, status: 'pending-delete' as const } : rec)))) {
        registryDegraded = true
      }
    }
    return { remaining, registryDegraded }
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

  private async assertSessionUnchanged(
    expectedUserId: number,
    expectedRefreshToken: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const changed = () => new ArkmePluginError('external-ai-account-changed', '即我账号已变化，请重新打开外部 AI', false, 409)
    if (this.accountScope.readyAccountUserId() !== expectedUserId) throw changed()
    const current = await this.runtime.requireSession()
    // Re-verify account ownership AND caller cancellation synchronously after the async session lookup
    // so there is zero async gap before committing local state or active ownership.
    if (this.accountScope.readyAccountUserId() !== expectedUserId
      || current.userId !== expectedUserId
      || current.refreshToken !== expectedRefreshToken) {
      throw changed()
    }
    if (signal?.aborted) {
      throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权已取消，请重试', true, 499)
    }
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
    options: { timeoutMs?: number | undefined; signal?: AbortSignal | undefined } = {},
  ): Promise<boolean> {
    if (options.signal?.aborted) return false
    const timeout = AbortSignal.timeout(Math.max(1, options.timeoutMs ?? COMPENSATION_TIMEOUT_MS))
    const requestSignal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
    try {
      const response = await this.openApiPostWithSession(
        '/api/v1/platform/api-key/delete',
        200,
        { key_id: keyId },
        bound,
        requestSignal,
        false,
      )
      await parseExternalAiApiKeyDeleteResult(response)
      return true
    } catch {
      return false
    }
  }

  private isCrashedCreatingRecord(rec: Pick<ExternalAiOwnedKeyRecord, 'keyId' | 'status' | 'ownerPid' | 'createdAt'>): boolean {
    if (rec.status !== 'creating') return false
    if (this.inFlightKeyIds.has(rec.keyId)) return false
    // If another live process owns this in-flight creation, NEVER treat it as a crashed transaction.
    if (rec.ownerPid !== undefined) {
      if (rec.ownerPid === this.ownerPid) return true
      return !this.isPidAlive(rec.ownerPid)
    }
    return this.now() - Date.parse(rec.createdAt) > CREATING_STALE_MS
  }

  private localConfigSnapshotContainsKey(
    raw: string | null | undefined,
    target: ExternalAiLocalConfigTarget,
    mcpUrl: string,
    keyId: string,
  ): boolean | 'unknown' {
    if (raw === undefined) return 'unknown'
    try {
      if (raw === null || raw.trim() === '') return false
      const parsed = JSON.parse(raw) as { mcpServers?: Record<string, unknown> }
      const entry = parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.mcpServers && typeof parsed.mcpServers === 'object'
        ? parsed.mcpServers.jotmo
        : undefined
      const state = inspectManagedLocalMcpEntry(entry, target, mcpUrl, new Set([keyId]))
      return state.kind === 'managed' && state.keyId === keyId
    } catch {
      return 'unknown'
    }
  }

  private async reconcilePendingDeletes(
    bound: {
      session: ArkmeSessionCredentials
      initialUserId: number
      scope: string
      origin: string
    },
    budget: ReconcileDeleteBudget,
  ): Promise<{ pendingCleanups: Array<{ id: string; target: ExternalAiLocalConfigTarget }>; registryDegraded: boolean }> {
    const inspected = await this.readRegistryForInspection()
    if (inspected.degraded) return { pendingCleanups: [], registryDegraded: true }
    const pending = inspected.records.filter(rec =>
      rec.accountScope === bound.scope
      && rec.openApiOrigin === bound.origin
      && (rec.status === 'pending-delete' || this.isCrashedCreatingRecord(rec)))
    if (pending.length === 0) return { pendingCleanups: [], registryDegraded: false }
    const mcpUrl = new URL('/mcp', bound.origin).href
    const removed = new Set<string>()
    const needsLocalCleanup = new Set<string>()
    const displacedToDelete = new Set<string>()
    const displacedResolvedIds = new Set<string>()
    const markPendingDelete = new Set<string>()
    const pendingCleanups: Array<{ id: string; target: ExternalAiLocalConfigTarget }> = []
    for (const rec of pending) {
      const remainingMs = budget.deadlineMs - this.now()
      if (budget.signal?.aborted || budget.remainingAttempts <= 0 || remainingMs <= 0) {
        if (rec.status === 'creating') {
          markPendingDelete.add(rec.keyId)
        }
        continue
      }
      budget.remainingAttempts -= 1
      if (await this.compensateDeleteKey(rec.keyId, bound, { timeoutMs: remainingMs, signal: budget.signal })) {
        // After deleting the orphaned server key, also clean up any matching local config written before a crash/rollback.
        let newKeyWasInLocalConfig = false
        let configSnapshot: string | null | undefined
        try {
          const configPath = this.resolveConfigPath(rec.target)
          const raw = await this.readTextFile(configPath)
          configSnapshot = raw
          const updated = planLocalMcpConfigRemoval(raw, rec.target, mcpUrl, rec.keyId)
          if (updated !== null) {
            newKeyWasInLocalConfig = true
            await this.writeTextFileAtomic(configPath, updated)
          }
          removed.add(rec.keyId)
        } catch {
          needsLocalCleanup.add(rec.keyId)
          pendingCleanups.push({ id: `apikey:${rec.keyId}`, target: rec.target })
        }

        // R4-F02: If a crashed reconnect already overwrote the previous key in local config (so the previous key
        // is no longer present on disk), also revoke the displaced previous key instead of leaving a phantom "connected" grant.
        // Reuse the single config snapshot read above so replacement state is never lost to a transient second read failure.
        if (rec.replacesKeyId && rec.replacesKeyId !== rec.keyId) {
          const oldStillPresent = this.localConfigSnapshotContainsKey(configSnapshot, rec.target, mcpUrl, rec.replacesKeyId)
          if (newKeyWasInLocalConfig || oldStillPresent === false) {
            displacedResolvedIds.add(rec.keyId)
            const displacedRemainingMs = budget.deadlineMs - this.now()
            if (!budget.signal?.aborted && budget.remainingAttempts > 0 && displacedRemainingMs > 0) {
              budget.remainingAttempts -= 1
              if (await this.compensateDeleteKey(rec.replacesKeyId, bound, { timeoutMs: displacedRemainingMs, signal: budget.signal })) {
                removed.add(rec.replacesKeyId)
              } else {
                displacedToDelete.add(rec.replacesKeyId)
              }
            } else {
              displacedToDelete.add(rec.replacesKeyId)
            }
          } else if (oldStillPresent === true) {
            displacedResolvedIds.add(rec.keyId)
          }
        }
      } else if (rec.status === 'creating') {
        markPendingDelete.add(rec.keyId)
      }
    }
    let registryDegraded = false
    if (removed.size > 0 || needsLocalCleanup.size > 0 || displacedToDelete.size > 0 || markPendingDelete.size > 0) {
      // Re-read fresh registry strictly so concurrent writes or corrupt files are never clobbered.
      const persisted = await this.updateRegistryBestEffort(current => current
        .filter(rec => !removed.has(rec.keyId))
        .map(rec => {
          if (needsLocalCleanup.has(rec.keyId)) {
            if (displacedResolvedIds.has(rec.keyId)) {
              const { replacesKeyId: _handled, ...rest } = rec
              return { ...rest, status: 'pending-local-cleanup' as const }
            }
            return { ...rec, status: 'pending-local-cleanup' as const }
          }
          if (displacedToDelete.has(rec.keyId) || markPendingDelete.has(rec.keyId)) {
            return { ...rec, status: 'pending-delete' as const }
          }
          return rec
        }))
      if (!persisted) registryDegraded = true
    }
    return { pendingCleanups, registryDegraded }
  }

  private async reconcileTodayPendingDeletes(
    bound: {
      session: ArkmeSessionCredentials
      initialUserId: number
      scope: string
      origin: string
    },
    budget: ReconcileDeleteBudget,
  ): Promise<{ registryDegraded: boolean }> {
    const inspected = await this.readTodayRegistryForInspection()
    if (inspected.degraded) return { registryDegraded: true }
    const pending = inspected.records.filter(rec =>
      rec.accountScope === bound.scope
      && rec.openApiOrigin === bound.origin
      && (rec.status === 'pending-delete' || this.isCrashedCreatingRecord(rec)))
    if (pending.length === 0) return { registryDegraded: false }
    const removed = new Set<string>()
    const markPendingDelete = new Set<string>()
    for (const rec of pending) {
      const remainingMs = budget.deadlineMs - this.now()
      if (budget.signal?.aborted || budget.remainingAttempts <= 0 || remainingMs <= 0) {
        if (rec.status === 'creating') {
          markPendingDelete.add(rec.keyId)
        }
        continue
      }
      budget.remainingAttempts -= 1
      if (await this.compensateDeleteKey(rec.keyId, bound, { timeoutMs: remainingMs, signal: budget.signal })) {
        removed.add(rec.keyId)
      } else if (rec.status === 'creating') {
        markPendingDelete.add(rec.keyId)
      }
    }
    let registryDegraded = false
    if (removed.size > 0 || markPendingDelete.size > 0) {
      const persisted = await this.updateTodayRegistryBestEffort(current => current
        .filter(rec => !removed.has(rec.keyId))
        .map(rec => markPendingDelete.has(rec.keyId) ? { ...rec, status: 'pending-delete' as const } : rec))
      if (!persisted) registryDegraded = true
    }
    return { registryDegraded }
  }

  private collectPendingRevokes(
    localRecords: readonly ExternalAiOwnedKeyRecord[],
    todayRecords: readonly ExternalAiTodayOwnedKeyRecord[],
    bound: { scope: string; origin: string },
  ): ExternalAiPendingRevoke[] {
    const out: ExternalAiPendingRevoke[] = []
    for (const rec of localRecords) {
      if (rec.accountScope === bound.scope
        && rec.openApiOrigin === bound.origin
        && (rec.status === 'pending-delete' || this.isCrashedCreatingRecord(rec))) {
        out.push({
          id: `apikey:${rec.keyId}`,
          target: rec.target,
          clientName: EXTERNAL_AI_API_KEY_NAMES[rec.target],
          createdAt: rec.createdAt,
        })
      }
    }
    for (const rec of todayRecords) {
      if (rec.accountScope === bound.scope
        && rec.openApiOrigin === bound.origin
        && (rec.status === 'pending-delete' || this.isCrashedCreatingRecord(rec))) {
        out.push({
          id: `apikey:${rec.keyId}`,
          target: 'today',
          clientName: EXTERNAL_AI_API_KEY_NAMES.today,
          createdAt: rec.createdAt,
        })
      }
    }
    return out
  }

  async listGrants(
    expectedAccountScope?: string,
    after = '',
    signal?: AbortSignal,
    options: { oauthOnly?: boolean; readOnly?: boolean } = {},
  ): Promise<ExternalAiGrantPage> {
    if (after !== '') assertExternalAiGrantId(after)
    const bound = await this.resolveBoundSession(expectedAccountScope, signal)
    const oauthResponse = await this.openApiPostWithSession('/oauth/grants/list', 200, { after }, bound, signal)
    const page = await parseExternalAiGrantPage(oauthResponse, new URL('/oauth/connections', bound.origin).href)

    // OAuth watch polling explicitly requests oauthOnly to avoid doubling shared OpenAPI control-plane rate-limit usage.
    if (after !== '' || options.oauthOnly === true) {
      return page
    }

    // Passive status tools (e.g. Harness MCP tool in another process) read active keys without mutating registry or deleting keys.
    if (options.readOnly === true) {
      const inspected = await this.readRegistryForInspection()
      const todayInspected = await this.readTodayRegistryForInspection()
      const anyDegraded = inspected.degraded || todayInspected.degraded
      const ownedActiveIds = new Set([
        ...inspected.records
          .filter(rec => rec.accountScope === bound.scope && rec.openApiOrigin === bound.origin && rec.status === 'active')
          .map(rec => rec.keyId),
        ...todayInspected.records
          .filter(rec => rec.accountScope === bound.scope && rec.openApiOrigin === bound.origin && rec.status === 'active')
          .map(rec => rec.keyId),
      ])
      if (ownedActiveIds.size === 0) {
        return anyDegraded ? { ...page, apiKeyLoadFailed: true } : page
      }
      let apiKeyGrants: ExternalAiGrant[] = []
      let apiKeyLoadFailed = anyDegraded
      try {
        const paginated = await this.listOwnedApiKeyGrantsPaginated(bound, ownedActiveIds, signal)
        apiKeyGrants = paginated.grants
        if (!paginated.complete) apiKeyLoadFailed = true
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
      }
    }

    if (signal?.aborted) {
      throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权列表请求已取消', true, 499)
    }

    const scopeKey = `${bound.scope}|${bound.origin}`
    return await this.withScopeLock(scopeKey, async () => {
      if (signal?.aborted) {
        throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权列表请求已取消', true, 499)
      }
      const reconcileBudget: ReconcileDeleteBudget = {
        remainingAttempts: this.autoReconcileMaxDeletes,
        deadlineMs: this.now() + this.autoReconcileBudgetMs,
        ...(signal ? { signal } : {}),
      }
      const deletedReconcile = await this.reconcilePendingDeletes(bound, reconcileBudget)
      const todayDeletedReconcile = await this.reconcileTodayPendingDeletes(bound, reconcileBudget)
      if (signal?.aborted) {
        throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权列表请求已取消', true, 499)
      }
      const localReconcile = await this.reconcilePendingLocalCleanups(bound, reconcileBudget)
      if (signal?.aborted) {
        throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权列表请求已取消', true, 499)
      }
      const inspected = await this.readRegistryForInspection()
      const todayInspected = await this.readTodayRegistryForInspection()
      const registryDegraded = deletedReconcile.registryDegraded
        || todayDeletedReconcile.registryDegraded
        || localReconcile.registryDegraded
        || inspected.degraded
        || todayInspected.degraded
      const pendingLocalCleanups = [...new Map(
        [...deletedReconcile.pendingCleanups, ...localReconcile.remaining].map(item => [item.id, item]),
      ).values()]
      const pendingRevokes = this.collectPendingRevokes(inspected.records, todayInspected.records, bound)

      const ownedActiveIds = new Set([
        ...inspected.records
          .filter(rec => rec.accountScope === bound.scope && rec.openApiOrigin === bound.origin && rec.status === 'active')
          .map(rec => rec.keyId),
        ...todayInspected.records
          .filter(rec => rec.accountScope === bound.scope && rec.openApiOrigin === bound.origin && rec.status === 'active')
          .map(rec => rec.keyId),
      ])
      if (ownedActiveIds.size === 0) {
        return {
          ...page,
          ...(pendingRevokes.length > 0 || registryDegraded ? { apiKeyManageUrl: new URL('/console', bound.origin).href } : {}),
          ...(registryDegraded ? { apiKeyLoadFailed: true } : {}),
          ...(pendingLocalCleanups.length > 0 ? { pendingLocalCleanups } : {}),
          ...(pendingRevokes.length > 0 ? { pendingRevokes } : {}),
        }
      }

      let apiKeyGrants: ExternalAiGrant[] = []
      let apiKeyLoadFailed = registryDegraded
      const extraPendingCleanups: Array<{ id: string; target: ExternalAiLocalConfigTarget }> = []
      try {
        const paginated = await this.listOwnedApiKeyGrantsPaginated(bound, ownedActiveIds, signal)
        apiKeyGrants = paginated.grants
        if (paginated.complete) {
          // Keys deleted externally (e.g. from /console) must clean up their matching local config BEFORE
          // dropping ownership; if local cleanup fails, preserve pending-local-cleanup so reconnect/retry stays unblocked.
          const liveIds = new Set(apiKeyGrants.map(grant => grant.id.slice('apikey:'.length)))
          const latest = await this.readRegistryForInspection()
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
                  const updated = planLocalMcpConfigRemoval(await this.readTextFile(configPath), rec.target, mcpUrl, rec.keyId)
                  if (updated !== null) await this.writeTextFileAtomic(configPath, updated)
                  cleanedIds.add(rec.keyId)
                } catch {
                  failedCleanupIds.add(rec.keyId)
                  extraPendingCleanups.push({ id: `apikey:${rec.keyId}`, target: rec.target })
                }
              }
              if (!(await this.updateRegistryBestEffort(current => current
                .filter(rec => !cleanedIds.has(rec.keyId))
                .map(rec => failedCleanupIds.has(rec.keyId) ? { ...rec, status: 'pending-local-cleanup' as const } : rec)))) {
                apiKeyLoadFailed = true
              }
            }
          }
          const latestToday = await this.readTodayRegistryForInspection()
          if (latestToday.degraded) {
            apiKeyLoadFailed = true
          } else {
            const vanishedToday = new Set(
              latestToday.records
                .filter(rec =>
                  rec.accountScope === bound.scope
                  && rec.openApiOrigin === bound.origin
                  && rec.status === 'active'
                  && !liveIds.has(rec.keyId))
                .map(rec => rec.keyId),
            )
            if (vanishedToday.size > 0) {
              if (!(await this.updateTodayRegistryBestEffort(current => current.filter(rec => !vanishedToday.has(rec.keyId))))) {
                apiKeyLoadFailed = true
              }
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
        ...(apiKeyGrants.length > 0 || pendingRevokes.length > 0 || apiKeyLoadFailed ? { apiKeyManageUrl: new URL('/console', bound.origin).href } : {}),
        ...(apiKeyLoadFailed ? { apiKeyLoadFailed: true } : {}),
        ...(allPendingCleanups.length > 0 ? { pendingLocalCleanups: allPendingCleanups } : {}),
        ...(pendingRevokes.length > 0 ? { pendingRevokes } : {}),
      }
    }, signal)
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
      // Strictly verify ownership across isolated registries BEFORE issuing any server delete or touching local configs.
      let localReadError: unknown
      let todayReadError: unknown
      let matchedLocal: ExternalAiOwnedKeyRecord | undefined
      let matchedToday: ExternalAiTodayOwnedKeyRecord | undefined
      try {
        matchedLocal = (await this.readRegistryStrict()).find(rec =>
          rec.keyId === parsed.keyId
          && rec.accountScope === bound.scope
          && rec.openApiOrigin === bound.origin
          && (rec.status === 'active'
            || rec.status === 'pending-local-cleanup'
            || rec.status === 'pending-delete'
            || this.isCrashedCreatingRecord(rec)))
      } catch (err) {
        localReadError = err
      }
      if (!matchedLocal) {
        try {
          matchedToday = (await this.readTodayRegistryStrict()).find(rec =>
            rec.keyId === parsed.keyId
            && rec.accountScope === bound.scope
            && rec.openApiOrigin === bound.origin
            && (rec.status === 'active'
              || rec.status === 'pending-delete'
              || this.isCrashedCreatingRecord(rec)))
        } catch (err) {
          todayReadError = err
        }
      }
      const matchedRecord = matchedLocal ?? matchedToday
      if (!matchedRecord) {
        if (localReadError) throw localReadError
        if (todayReadError) throw todayReadError
        throw new ArkmePluginError(
          'external-ai-not-owned',
          '该密钥不属于当前即我客户端管理的专属连接，请在开发者控制台手动管理',
          false,
          403,
        )
      }

      if (matchedRecord.status === 'active'
        || matchedRecord.status === 'pending-delete'
        || this.isCrashedCreatingRecord(matchedRecord)) {
        const response = await this.openApiPostWithSession(
          '/api/v1/platform/api-key/delete',
          200,
          { key_id: parsed.keyId },
          bound,
          signal,
        )
        await parseExternalAiApiKeyDeleteResult(response)
      }

      if (matchedLocal) {
        const mcpUrl = new URL('/mcp', bound.origin).href
        let newKeyWasInLocalConfig = false
        let localCleanupFailed = false
        let configSnapshot: string | null | undefined
        try {
          const configPath = this.resolveConfigPath(matchedLocal.target)
          const raw = await this.readTextFile(configPath)
          configSnapshot = raw
          const updated = planLocalMcpConfigRemoval(raw, matchedLocal.target, mcpUrl, parsed.keyId)
          if (updated !== null) {
            newKeyWasInLocalConfig = true
            await this.writeTextFileAtomic(configPath, updated)
          }
        } catch {
          localCleanupFailed = true
        }

        // Keep manual revoke lifecycle consistent with auto-reconcile: reuse the single config snapshot read above
        // (no second read) so a transient second read failure can never lose replacesKeyId when removing the record.
        const displacedKeyId = matchedLocal.replacesKeyId && matchedLocal.replacesKeyId !== parsed.keyId
          ? matchedLocal.replacesKeyId
          : undefined
        let displacedResolved = false
        let displacedDeleted = false
        let displacedPendingDelete = false
        if (displacedKeyId) {
          const oldStillPresent = this.localConfigSnapshotContainsKey(configSnapshot, matchedLocal.target, mcpUrl, displacedKeyId)
          if (newKeyWasInLocalConfig || oldStillPresent === false) {
            displacedResolved = true
            if (await this.compensateDeleteKey(displacedKeyId, bound, { signal })) {
              displacedDeleted = true
            } else {
              displacedPendingDelete = true
            }
          } else if (oldStillPresent === true) {
            displacedResolved = true
          }
        }

        const registryPersisted = await this.updateRegistryBestEffort(current => {
          let next = localCleanupFailed
            ? current.map(rec => {
                if (rec.keyId !== parsed.keyId) return rec
                if (displacedResolved) {
                  const { replacesKeyId: _handled, ...rest } = rec
                  return { ...rest, status: 'pending-local-cleanup' as const }
                }
                return { ...rec, status: 'pending-local-cleanup' as const }
              })
            : current.filter(rec => rec.keyId !== parsed.keyId)
          if (displacedKeyId) {
            if (displacedDeleted) {
              next = next.filter(rec => rec.keyId !== displacedKeyId)
            } else if (displacedPendingDelete) {
              next = next.map(rec => rec.keyId === displacedKeyId ? { ...rec, status: 'pending-delete' as const } : rec)
            }
          }
          return next
        })

        return {
          revoked: true,
          ...(localCleanupFailed ? { localCleanupFailed: true, cleanupTarget: matchedLocal.target } : {}),
          ...(!registryPersisted ? { registryPersistFailed: true } : {}),
          ...(displacedPendingDelete ? { displacedRevokePending: true } : {}),
        }
      } else {
        const registryPersisted = await this.updateTodayRegistryBestEffort(current => current.filter(rec => rec.keyId !== parsed.keyId))
        return {
          revoked: true,
          ...(!registryPersisted ? { registryPersistFailed: true } : {}),
        }
      }
    }, signal)
  }

  async connectLocalClient(
    expectedAccountScope: string,
    target: ExternalAiLocalClientTarget,
    signal?: AbortSignal,
  ): Promise<{ grant: ExternalAiGrant }> {
    const bound = await this.resolveBoundSession(expectedAccountScope, signal)
    const scopeKey = `${bound.scope}|${bound.origin}`
    return await this.withScopeLock(scopeKey, async () => {
      await this.assertSessionUnchanged(bound.initialUserId, bound.initialRefreshToken, signal)

      if (!isLocalConfigFileTarget(target)) {
        // Fail closed: Today's built-in 'jiwo' connector targets official PROD only.
        if (this.runtime.config.environment !== 'prod' || bound.origin !== TODAY_PROD_OPENAPI_ORIGIN) {
          throw new ArkmePluginError(
            'external-ai-today-prod-only',
            'Today 内置「即我」连接器仅支持正式环境，非正式环境请使用自定义 MCP 配置',
            false,
            400,
          )
        }
        if (signal?.aborted) {
          throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权已取消，请重试', true, 499)
        }
        // Fail fast if Today ownership registry is corrupt OR not atomically writable BEFORE minting any server API key.
        const initialTodayRecords = await this.readTodayRegistryStrict()
        await this.writeTextFileAtomic(this.todayRegistryPath, serializeTodayOwnedKeyRegistry(initialTodayRecords))
        // Clipboard-handoff vault targets (e.g. Today AI) mint a dedicated revocable key in Host and write it
        // directly to the OS clipboard over stdin so the raw API key never crosses into the browser renderer.
        const keyName = EXTERNAL_AI_API_KEY_NAMES[target]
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
        try {
          await this.updateTodayRegistryStrict(current => [
            ...current.filter(rec => rec.keyId !== created.keyId),
            {
              keyId: created.keyId,
              target: 'today',
              accountScope: bound.scope,
              openApiOrigin: bound.origin,
              createdAt: created.grant.approvedAt,
              status: 'creating' as const,
              ownerPid: this.ownerPid,
            },
          ])
          if (signal?.aborted) {
            throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权已取消，请重试', true, 499)
          }
          await this.assertSessionUnchanged(bound.initialUserId, bound.initialRefreshToken, signal)
          try {
            await this.writeClipboardText(created.apiKey, signal)
          } catch (clipError) {
            if (clipError instanceof ArkmePluginError) throw clipError
            throw new ArkmePluginError('external-ai-clipboard-failed', '无法将专属连接密钥写入系统剪贴板，请检查系统权限后重试', true, 500)
          }
          // Re-verify request cancellation and active account session AFTER async clipboard delivery;
          // assertSessionUnchanged checks both readyAccountUserId and signal.aborted synchronously after requireSession(),
          // leaving zero async gap before committing the active ownership record.
          if (signal?.aborted) {
            throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权已取消，请重试', true, 499)
          }
          await this.assertSessionUnchanged(bound.initialUserId, bound.initialRefreshToken, signal)
          await this.updateTodayRegistryStrict(current => [
            ...current.filter(rec => rec.keyId !== created.keyId),
            {
              keyId: created.keyId,
              target: 'today',
              accountScope: bound.scope,
              openApiOrigin: bound.origin,
              createdAt: created.grant.approvedAt,
              status: 'active' as const,
            },
          ], {
            beforeCommit: () => this.assertSessionUnchanged(bound.initialUserId, bound.initialRefreshToken, signal),
          })
        } catch (error) {
          const deleted = await this.compensateDeleteKey(created.keyId, bound)
          const pendingPersisted = deleted
            ? await this.updateTodayRegistryBestEffort(current => current.filter(rec => rec.keyId !== created.keyId))
            : await this.updateTodayRegistryBestEffort(current => [
                ...current.filter(rec => rec.keyId !== created.keyId),
                {
                  keyId: created.keyId,
                  target: 'today',
                  accountScope: bound.scope,
                  openApiOrigin: bound.origin,
                  createdAt: created.grant.approvedAt,
                  status: 'pending-delete' as const,
                },
              ])
          if (!deleted) {
            const isAuthError = error instanceof ArkmePluginError
              && (error.code === 'external-ai-account-changed' || error.code === 'external-ai-login-required')
            if (!isAuthError) {
              const isClipboardError = error instanceof ArkmePluginError && error.code === 'external-ai-clipboard-failed'
              if (pendingPersisted) {
                throw new ArkmePluginError(
                  isClipboardError ? 'external-ai-clipboard-rollback-pending' : 'external-ai-rollback-pending',
                  isClipboardError
                    ? '无法将专属连接密钥写入系统剪贴板，且未能确认自动撤销已签发密钥，请在下方重试撤销或前往开发者控制台手动删除'
                    : '未能完成 Today AI 授权，且未能确认自动撤销已签发密钥，请在下方重试撤销或前往开发者控制台手动删除',
                  true,
                  502,
                )
              }
              throw new ArkmePluginError(
                isClipboardError ? 'external-ai-clipboard-rollback-untracked' : 'external-ai-rollback-untracked',
                isClipboardError
                  ? '无法将专属连接密钥写入系统剪贴板，且未能确认自动撤销或保存待撤销记录，请前往开发者控制台检查并手动删除多余的 Today AI 密钥'
                  : '未能完成 Today AI 授权，且未能确认自动撤销或保存待撤销记录，请前往开发者控制台检查并手动删除多余的 Today AI 密钥',
                false,
                502,
              )
            }
          }
          throw error
        } finally {
          this.inFlightKeyIds.delete(created.keyId)
        }
        return { grant: created.grant }
      }

      // Reconcile any previously failed local cleanups and read registry strictly before creating any server key.
      await this.reconcilePendingLocalCleanups(bound)
      const initialRegistry = await this.readRegistryStrict()

      const mcpUrl = new URL('/mcp', bound.origin).href
      const configPath = this.resolveConfigPath(target)
      const ownedForTarget = new Set(
        initialRegistry
          .filter(rec => rec.accountScope === bound.scope
            && rec.openApiOrigin === bound.origin
            && rec.target === target
            && (rec.status === 'active' || rec.status === 'pending-local-cleanup'))
          .map(rec => rec.keyId),
      )

      // Pre-validate local config before creating any server API key, and record any key being replaced.
      const preCheck = assertLocalMcpConfigWritable(await this.readTextFile(configPath), target, mcpUrl, ownedForTarget)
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

      const rollbackCreatedKey = async (localConfigStillContainsKey: boolean, displacedPreviousKeyId?: string) => {
        const deleted = await this.compensateDeleteKey(created.keyId, bound)
        let deletedDisplaced = false
        if (displacedPreviousKeyId && displacedPreviousKeyId !== created.keyId) {
          deletedDisplaced = await this.compensateDeleteKey(displacedPreviousKeyId, bound)
        }
        await this.updateRegistryBestEffort(current => {
          let next = current.filter(rec => rec.keyId !== created.keyId)
          if (displacedPreviousKeyId && displacedPreviousKeyId !== created.keyId) {
            next = deletedDisplaced
              ? next.filter(rec => rec.keyId !== displacedPreviousKeyId)
              : next.map(rec => rec.keyId === displacedPreviousKeyId ? { ...rec, status: 'pending-delete' as const } : rec)
          }
          if (!deleted) {
            next.push({
              keyId: created.keyId,
              target,
              accountScope: bound.scope,
              openApiOrigin: bound.origin,
              createdAt: created.grant.approvedAt,
              status: 'pending-delete',
              ...(preCheck.previousKeyId ? { replacesKeyId: preCheck.previousKeyId } : {}),
            })
          } else if (localConfigStillContainsKey) {
            // Server key was revoked, but local revert failed: retain pending-local-cleanup so reconnect/reconcile cleans it.
            next.push({
              keyId: created.keyId,
              target,
              accountScope: bound.scope,
              openApiOrigin: bound.origin,
              createdAt: created.grant.approvedAt,
              status: 'pending-local-cleanup',
            })
          }
          return next
        })
      }

      let previousKeyId: string | undefined = preCheck.previousKeyId
      let previousNeedsServerDelete = false
      let previousRawConfig: string | null = null
      let wroteLocalConfig = false
      try {
        // Journal the minted key as 'creating' with ownerPid & replacesKeyId BEFORE touching the client config
        // so cross-process readers recognize live ownership and crash recovery keeps replacement state consistent.
        await this.updateRegistryStrict(current => [
          ...current.filter(rec => rec.keyId !== created.keyId),
          {
            keyId: created.keyId,
            target,
            accountScope: bound.scope,
            openApiOrigin: bound.origin,
            createdAt: created.grant.approvedAt,
            status: 'creating' as const,
            ownerPid: this.ownerPid,
            ...(preCheck.previousKeyId ? { replacesKeyId: preCheck.previousKeyId } : {}),
          },
        ])

        if (signal?.aborted) {
          throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权已取消，请重试', true, 499)
        }
        // Re-verify active session, refreshToken, and caller cancellation right before touching disk.
        await this.assertSessionUnchanged(bound.initialUserId, bound.initialRefreshToken, signal)
        previousRawConfig = await this.readTextFile(configPath)
        const planned = planLocalMcpConfigWrite(previousRawConfig, target, mcpUrl, created.apiKey, ownedForTarget)
        previousKeyId = planned.previousKeyId
        await this.writeTextFileAtomic(configPath, planned.content, {
          beforeCommit: () => this.assertSessionUnchanged(bound.initialUserId, bound.initialRefreshToken, signal),
        })
        wroteLocalConfig = true

        // Atomically commit new key as 'active' AND transition any replaced previousKeyId to 'pending-delete'
        // (or drop it if it was already revoked locally as 'pending-local-cleanup'), eliminating any post-commit
        // crash window where both old and new keys remain 'active'.
        await this.updateRegistryStrict(current => {
          const prevRec = previousKeyId && previousKeyId !== created.keyId
            ? current.find(rec => rec.keyId === previousKeyId)
            : undefined
          previousNeedsServerDelete = prevRec !== undefined && prevRec.status !== 'pending-local-cleanup'
          const next = current
            .filter(rec => rec.keyId !== created.keyId
              && !(previousKeyId && rec.keyId === previousKeyId && rec.status === 'pending-local-cleanup'))
            .map(rec => previousKeyId && previousKeyId !== created.keyId && rec.keyId === previousKeyId
              ? { ...rec, status: 'pending-delete' as const }
              : rec)
          next.push({
            keyId: created.keyId,
            target,
            accountScope: bound.scope,
            openApiOrigin: bound.origin,
            createdAt: created.grant.approvedAt,
            status: 'active' as const,
          })
          return next
        }, {
          beforeCommit: () => this.assertSessionUnchanged(bound.initialUserId, bound.initialRefreshToken, signal),
        })
      } catch (error) {
        let localConfigStillContainsKey = false
        let displacedPreviousKeyId: string | undefined
        if (wroteLocalConfig) {
          try {
            if (previousRawConfig !== null) {
              await this.writeTextFileAtomic(configPath, previousRawConfig)
            } else {
              const reverted = planLocalMcpConfigRemoval(await this.readTextFile(configPath), target, mcpUrl, created.keyId)
              if (reverted !== null) await this.writeTextFileAtomic(configPath, reverted)
            }
          } catch {
            localConfigStillContainsKey = true
            // Local revert failed after overwriting previousKeyId: do not leave previousKeyId as a phantom active grant.
            if (previousKeyId) displacedPreviousKeyId = previousKeyId
          }
        }
        await rollbackCreatedKey(localConfigStillContainsKey, displacedPreviousKeyId)
        throw error
      } finally {
        this.inFlightKeyIds.delete(created.keyId)
      }

      if (previousKeyId && previousKeyId !== created.keyId && previousNeedsServerDelete) {
        const deletedOld = await this.compensateDeleteKey(previousKeyId, bound)
        if (deletedOld) {
          await this.updateRegistryBestEffort(current => current.filter(rec => rec.keyId !== previousKeyId))
        }
      }

      return { grant: created.grant }
    }, signal)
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
