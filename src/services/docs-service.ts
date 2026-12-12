// PARITY_SPEC: docs/feature-parity/web-docs-and-sheets-suite.md
import { randomBytes } from 'node:crypto'
import {
  docsReturnPathFromInput,
  parseDocsLinkTarget,
  sanitizeDocsOpenPath,
  type ArkmeDocsLinkPreview,
  type ArkmeDocsNotification,
  type ArkmeDocsNotificationPage,
  type ArkmeDocsNotificationSummary,
  type ArkmeDocsOpenInput,
  type ArkmeDocsOpenResult,
} from '../docs-contract.js'
import type { ArkmeSessionCredentials } from '../keychain-store.js'
import { ArkmePluginError, ServiceRuntime, objectValue, stringValue } from './service.js'

interface PendingDocsSsoHandoff {
  readonly nonce: string
  readonly userId: number
  readonly refreshToken: string
  readonly docsOrigin: string
  readonly returnPath: string
  readonly expiresAt: number
  used: boolean
}

interface DocsScopedSession {
  readonly accountKey: string
  readonly refreshToken: string
  readonly docsOrigin: string
  readonly accessToken: string
  readonly expiresAt: number
}

const MAX_PENDING_HANDOFFS = 32
const HANDOFF_TTL_MS = 60_000
const DOCS_SESSION_TTL_MS = 5 * 60_000
const SAFE_STATE_RE = /^[A-Za-z0-9._-]{8,128}$/
const SAFE_NONCE_RE = /^[A-Za-z0-9_-]{16,128}$/

function positiveInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
}

function timestampMillis(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1_000_000_000_000 ? Math.trunc(value * 1000) : Math.trunc(value)
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return 0
}

function normalizeNotification(raw: unknown): ArkmeDocsNotification | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const item = raw as Record<string, unknown>
  const id = stringValue(item.id).trim()
  const nodeId = stringValue(item.node_id).trim()
  const threadId = stringValue(item.thread_id).trim()
  if (!id || !nodeId) return undefined
  const teamId = positiveInt(item.team_id)
  const teamJotmoId = stringValue(item.team_jotmo_id).trim()
  const quoteExcerpt = stringValue(item.quote_excerpt).trim()
  const isRead = typeof item.is_read === 'boolean' ? item.is_read : Boolean(item.read_at)
  return {
    id,
    kind: stringValue(item.kind).trim() || 'mention',
    nodeId,
    nodeType: stringValue(item.node_type).trim() || 'doc',
    nodeTitle: stringValue(item.node_title).trim(),
    spaceId: stringValue(item.space_id).trim(),
    spaceName: stringValue(item.space_name).trim(),
    ...(teamId > 0 ? { teamId } : {}),
    ...(teamJotmoId ? { teamJotmoId } : {}),
    threadId,
    threadStatus: stringValue(item.thread_status).trim() || 'open',
    commentId: stringValue(item.comment_id).trim(),
    actorId: positiveInt(item.actor_id),
    actorName: stringValue(item.actor_name).trim(),
    ...(quoteExcerpt ? { quoteExcerpt } : {}),
    commentExcerpt: stringValue(item.comment_excerpt).trim(),
    isRead,
    createdAtMillis: timestampMillis(item.created_at),
    openPath: sanitizeDocsOpenPath(stringValue(item.open_path) || `/?node=${encodeURIComponent(nodeId)}${threadId ? `&thread=${encodeURIComponent(threadId)}` : ''}`),
  }
}

export class DocsService {
  private readonly pendingHandoffs = new Map<string, PendingDocsSsoHandoff>()
  private docsSessionCache: DocsScopedSession | undefined
  private tokenInflight: { key: string; promise: Promise<string> } | undefined

  constructor(private readonly runtime: ServiceRuntime) {
    this.runtime.subscribeAccountScope(() => {
      this.resetScopedState()
    })
  }

  dispose(): void {
    this.resetScopedState()
  }

  private resetScopedState(): void {
    this.pendingHandoffs.clear()
    this.docsSessionCache = undefined
    this.tokenInflight = undefined
  }

  private resolveDocsOrigin(): string {
    const configured = this.runtime.config.docsBaseUrl?.trim()
    if (configured) return configured.replace(/\/+$/, '')
    return this.runtime.config.environment === 'prod'
      ? 'https://docs.jotmo.cc'
      : 'https://jotmo-docs.senguo.me'
  }

  private resolveDocsApiOrigin(): string {
    const configured = this.runtime.config.docsApiBaseUrl?.trim()
    if (configured) return configured.replace(/\/+$/, '')
    return this.runtime.config.environment === 'prod'
      ? 'https://docs-api.jotmo.cc'
      : 'https://jotmo-docs-api.senguo.me'
  }

  private async postWithSessionRefresh<T>(
    baseUrl: string,
    path: string,
    body: Record<string, unknown>,
    initialSession: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<{ data: T; session: ArkmeSessionCredentials }> {
    let session = initialSession
    const scope = this.runtime.requestScope(session.userId)
    try {
      const data = await this.runtime.post<T>(
        baseUrl,
        path,
        body,
        session.accessToken,
        [200],
        signal,
        false,
        { scope },
      )
      return { data, session }
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || error.code !== 'auth-http-401') {
        throw error
      }
      session = await this.runtime.refreshAccessToken(session, signal)
      const data = await this.runtime.post<T>(
        baseUrl,
        path,
        body,
        session.accessToken,
        [200],
        signal,
        false,
        { scope },
      )
      return { data, session }
    }
  }

  private pruneExpiredHandoffs(now = Date.now()): void {
    for (const [key, item] of this.pendingHandoffs) {
      if (item.used || item.expiresAt <= now) {
        this.pendingHandoffs.delete(key)
      }
    }
    while (this.pendingHandoffs.size >= MAX_PENDING_HANDOFFS) {
      const oldest = this.pendingHandoffs.keys().next().value
      if (oldest === undefined) break
      this.pendingHandoffs.delete(oldest)
    }
  }

  async prepareOpenUrl(
    input: ArkmeDocsOpenInput = {},
    options: { handoffOrigin?: string } = {},
  ): Promise<ArkmeDocsOpenResult> {
    const session = await this.runtime.requireSession()
    const docsOrigin = this.resolveDocsOrigin()
    const returnPath = docsReturnPathFromInput(input)
    const handoffOrigin = options.handoffOrigin?.trim().replace(/\/+$/, '')

    if (!handoffOrigin) {
      return {
        url: `${docsOrigin}${returnPath}`,
        openedInBrowser: false,
      }
    }

    this.pruneExpiredHandoffs()
    const nonce = randomBytes(24).toString('base64url')
    this.pendingHandoffs.set(nonce, {
      nonce,
      userId: session.userId,
      refreshToken: session.refreshToken,
      docsOrigin,
      returnPath,
      expiresAt: Date.now() + HANDOFF_TTL_MS,
      used: false,
    })

    const startUrl = new URL('/sso', docsOrigin)
    startUrl.searchParams.set('dsh_handoff', '1')
    startUrl.searchParams.set('handoff_origin', handoffOrigin)
    startUrl.searchParams.set('handoff_nonce', nonce)
    if (returnPath !== '/') {
      startUrl.searchParams.set('return_to', returnPath)
    }
    return {
      url: startUrl.toString(),
      openedInBrowser: false,
    }
  }

  async completeSsoHandoff(params: {
    nonce: string
    state: string
    returnTo?: string
    signal?: AbortSignal
  }): Promise<{ redirectUrl: string }> {
    const nonce = params.nonce.trim()
    const state = params.state.trim()
    if (!SAFE_NONCE_RE.test(nonce) || !SAFE_STATE_RE.test(state)) {
      throw new ArkmePluginError('docs-sso-invalid', '桌面端免密登录参数无效，请重新打开即我文档', false, 400)
    }
    const entry = this.pendingHandoffs.get(nonce)
    this.pendingHandoffs.delete(nonce)
    if (!entry || entry.used || entry.expiresAt <= Date.now()) {
      throw new ArkmePluginError('docs-sso-expired', '免密登录握手已过期，请从桌面端重新打开即我文档', false, 403)
    }
    entry.used = true

    const session = await this.runtime.accountScopedSession()
    if (!session || session.userId !== entry.userId || session.refreshToken !== entry.refreshToken) {
      throw new ArkmePluginError('login-context-changed', '当前登录账号已变更，请重新打开即我文档', false, 403)
    }

    const { data } = await this.postWithSessionRefresh<Record<string, unknown>>(
      this.runtime.config.authBaseUrl,
      '/api/public/v1/auth/web-sso-code',
      {
        audience: 'docs',
        redirect_origin: entry.docsOrigin,
      },
      session,
      params.signal,
    )
    const obj = objectValue(data)
    const code = stringValue(obj.code).trim()
    if (!code) {
      throw new ArkmePluginError('docs-sso-unavailable', '无法获取统一登录临时凭证，请重试', true, 502)
    }

    const afterSession = await this.runtime.accountScopedSession()
    if (!afterSession || afterSession.userId !== session.userId || afterSession.refreshToken !== session.refreshToken) {
      throw new ArkmePluginError('login-context-changed', '当前登录账号已变更，请重新打开即我文档', false, 403)
    }

    const safeReturn = params.returnTo ? sanitizeDocsOpenPath(params.returnTo) : entry.returnPath
    const callbackUrl = new URL('/sso', entry.docsOrigin)
    callbackUrl.searchParams.set('code', code)
    callbackUrl.searchParams.set('state', state)
    if (safeReturn !== '/') {
      callbackUrl.searchParams.set('return_to', safeReturn)
    }
    return { redirectUrl: callbackUrl.toString() }
  }

  async previewLink(rawUrl: string, signal?: AbortSignal): Promise<ArkmeDocsLinkPreview | null> {
    const target = parseDocsLinkTarget(rawUrl)
    if (!target || target.environment !== this.runtime.config.environment) {
      return null
    }
    const session = await this.runtime.accountScopedSession()
    if (!session) {
      return {
        resolved: false,
        available: false,
        reason: 'login_required',
        targetKind: target.kind,
        canonicalUrl: target.canonicalUrl,
      }
    }
    const { data, session: usedSession } = await this.postWithSessionRefresh<Record<string, unknown>>(
      this.runtime.config.chatBaseUrl,
      '/api/v1/chats/links/docs-preview',
      { url: target.canonicalUrl },
      session,
      signal,
    )
    const afterSession = await this.runtime.accountScopedSession()
    if (
      signal?.aborted ||
      usedSession.userId !== session.userId ||
      afterSession?.userId !== session.userId ||
      afterSession.refreshToken !== usedSession.refreshToken
    ) {
      return null
    }
    const wrapper = objectValue(data)
    const raw = objectValue(wrapper.preview ?? wrapper)
    const reason = stringValue(raw.reason).trim()
    const targetKind = stringValue(raw.target_kind).trim()
    const nodeId = stringValue(raw.node_id).trim()
    const nodeType = stringValue(raw.node_type).trim()
    const title = stringValue(raw.title).trim()
    const spaceId = stringValue(raw.space_id).trim()
    const spaceName = stringValue(raw.space_name).trim()
    const spaceKind = stringValue(raw.space_kind).trim()
    const teamJotmoId = stringValue(raw.team_jotmo_id).trim()
    const shareMode = stringValue(raw.share_mode).trim()
    const openPath = stringValue(raw.open_path).trim()
    const canonicalUrl = stringValue(raw.canonical_url).trim()
    return {
      resolved: raw.resolved === true,
      available: raw.available === true,
      ...(reason ? { reason } : {}),
      ...(targetKind ? { targetKind } : {}),
      ...(nodeId ? { nodeId } : {}),
      ...(nodeType ? { nodeType } : {}),
      ...(title ? { title } : {}),
      ...(spaceId ? { spaceId } : {}),
      ...(spaceName ? { spaceName } : {}),
      ...(spaceKind ? { spaceKind } : {}),
      ...(teamJotmoId ? { teamJotmoId } : {}),
      ...(shareMode ? { shareMode } : {}),
      ...(typeof raw.is_public === 'boolean' ? { isPublic: raw.is_public } : {}),
      ...(typeof raw.can_open === 'boolean' ? { canOpen: raw.can_open } : {}),
      ...(openPath ? { openPath: sanitizeDocsOpenPath(openPath) } : {}),
      canonicalUrl: canonicalUrl || target.canonicalUrl,
    }
  }

  private async ensureDocsToken(session: ArkmeSessionCredentials, forceRefresh = false, signal?: AbortSignal): Promise<string> {
    const accountKey = `${this.runtime.config.environment}:${session.userId}`
    const docsOrigin = this.resolveDocsOrigin()
    const inflightKey = `${accountKey}\0${session.refreshToken}\0${docsOrigin}`
    const now = Date.now()
    if (
      !forceRefresh &&
      this.docsSessionCache &&
      this.docsSessionCache.accountKey === accountKey &&
      this.docsSessionCache.refreshToken === session.refreshToken &&
      this.docsSessionCache.docsOrigin === docsOrigin &&
      this.docsSessionCache.expiresAt > now
    ) {
      return this.docsSessionCache.accessToken
    }

    if (!forceRefresh && this.tokenInflight?.key === inflightKey) {
      return await this.tokenInflight.promise
    }

    const op = (async () => {
      const { data: ssoData, session: activeSession } = await this.postWithSessionRefresh<Record<string, unknown>>(
        this.runtime.config.authBaseUrl,
        '/api/public/v1/auth/web-sso-code',
        { audience: 'docs', redirect_origin: docsOrigin },
        session,
        signal,
      )
      const code = stringValue(objectValue(ssoData).code).trim()
      if (!code) {
        throw new ArkmePluginError('docs-auth-unavailable', '获取即我文档授权凭证失败', true, 502)
      }

      const exchanged = await this.runtime.post<Record<string, unknown>>(
        this.resolveDocsApiOrigin(),
        '/api/public/v1/auth/sso/exchange',
        { code, redirect_origin: docsOrigin },
        undefined,
        [0],
        signal,
      )
      const accessToken = stringValue(objectValue(exchanged).access_token).trim()
      if (!accessToken) {
        throw new ArkmePluginError('docs-auth-unavailable', '即我文档登录态交换失败', true, 502)
      }

      const current = await this.runtime.accountScopedSession()
      if (current?.userId !== activeSession.userId || current.refreshToken !== activeSession.refreshToken) {
        throw new ArkmePluginError('login-context-changed', '账号已切换，请重试', false, 409)
      }

      this.docsSessionCache = {
        accountKey,
        refreshToken: activeSession.refreshToken,
        docsOrigin,
        accessToken,
        expiresAt: Date.now() + DOCS_SESSION_TTL_MS,
      }
      return accessToken
    })()

    this.tokenInflight = { key: inflightKey, promise: op }
    try {
      return await op
    } finally {
      if (this.tokenInflight?.promise === op) {
        this.tokenInflight = undefined
      }
    }
  }

  private async callDocsApi<T>(
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
    options: { accountKey?: string; lane?: 'interactive-read' | 'background-read' | 'write' } = {},
  ): Promise<T> {
    const initialSession = await this.runtime.requireSession()
    const initialKey = `${this.runtime.config.environment}:${initialSession.userId}`
    if (options.accountKey && options.accountKey !== initialKey) {
      throw new ArkmePluginError('docs-account-changed', '账号已切换，请重试', false, 409)
    }

    const assertSameAccount = (candidate: ArkmeSessionCredentials | undefined): ArkmeSessionCredentials => {
      if (
        !candidate ||
        candidate.userId !== initialSession.userId ||
        candidate.refreshToken !== initialSession.refreshToken ||
        `${this.runtime.config.environment}:${candidate.userId}` !== initialKey
      ) {
        throw new ArkmePluginError('docs-account-changed', '账号已切换，请重试', false, 409)
      }
      return candidate
    }

    const invoke = async (forceRefresh: boolean, activeSession: ArkmeSessionCredentials): Promise<T> => {
      assertSameAccount(activeSession)
      const docsToken = await this.ensureDocsToken(activeSession, forceRefresh, signal)
      return await this.runtime.post<T>(
        this.resolveDocsApiOrigin(),
        path,
        body,
        docsToken,
        [0],
        signal,
        false,
        {
          scope: this.runtime.requestScope(activeSession.userId),
          lane: options.lane ?? 'interactive-read',
          ...(options.lane === 'write'
            ? {}
            : { key: `owner-read:docs-notifications:${path}:${JSON.stringify(body)}` }),
        },
      )
    }

    let result: T
    try {
      result = await invoke(false, initialSession)
    } catch (error) {
      if (!(error instanceof ArkmePluginError) || error.code !== 'auth-http-401') {
        throw error
      }
      this.docsSessionCache = undefined
      const retrySession = assertSameAccount(await this.runtime.requireSession())
      result = await invoke(true, retrySession)
    }

    const after = await this.runtime.accountScopedSession()
    if (signal?.aborted) {
      throw new ArkmePluginError('docs-account-changed', '账号已切换，请重试', false, 409)
    }
    assertSameAccount(after)
    return result
  }

  async notificationSummary(signal?: AbortSignal, accountKey?: string): Promise<ArkmeDocsNotificationSummary> {
    const raw = await this.callDocsApi<Record<string, unknown>>(
      '/api/v1/docs/notifications/summary',
      {},
      signal,
      { ...(accountKey ? { accountKey } : {}), lane: 'background-read' },
    )
    const obj = objectValue(raw)
    const count = typeof obj.unread_count === 'number' && Number.isFinite(obj.unread_count)
      ? Math.max(0, Math.trunc(obj.unread_count))
      : 0
    return { unreadCount: count }
  }

  async listNotifications(
    input: { unreadOnly?: boolean; limit?: number; accountKey?: string } = {},
    signal?: AbortSignal,
  ): Promise<ArkmeDocsNotificationPage> {
    const raw = await this.callDocsApi<Record<string, unknown>>(
      '/api/v1/docs/notifications/list',
      {
        unread_only: Boolean(input.unreadOnly),
        limit: typeof input.limit === 'number' && input.limit > 0 ? Math.min(100, Math.trunc(input.limit)) : 30,
      },
      signal,
      { ...(input.accountKey ? { accountKey: input.accountKey } : {}), lane: 'interactive-read' },
    )
    const obj = objectValue(raw)
    const rawItems = Array.isArray(obj.items) ? obj.items : []
    const items = rawItems
      .map(normalizeNotification)
      .filter((item): item is ArkmeDocsNotification => item !== undefined)
    const unreadCount = typeof obj.unread_count === 'number' && Number.isFinite(obj.unread_count)
      ? Math.max(0, Math.trunc(obj.unread_count))
      : items.filter(item => !item.isRead).length
    return { items, unreadCount }
  }

  async markNotificationsRead(
    input: { notificationIds?: readonly string[]; threadId?: string; markAll?: boolean; accountKey?: string } = {},
    signal?: AbortSignal,
  ): Promise<{ updatedCount: number }> {
    const raw = await this.callDocsApi<Record<string, unknown>>(
      '/api/v1/docs/notifications/read',
      {
        ...(input.notificationIds?.length ? { notification_ids: [...input.notificationIds] } : {}),
        ...(input.threadId ? { thread_id: input.threadId } : {}),
        ...(input.markAll ? { mark_all: true } : {}),
      },
      signal,
      { ...(input.accountKey ? { accountKey: input.accountKey } : {}), lane: 'write' },
    )
    const obj = objectValue(raw)
    const updatedCount = typeof obj.updated_count === 'number' && Number.isFinite(obj.updated_count)
      ? Math.max(0, Math.trunc(obj.updated_count))
      : 0
    return { updatedCount }
  }
}
