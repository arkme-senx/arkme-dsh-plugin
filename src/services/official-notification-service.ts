// PARITY_SPEC: docs/feature-parity/group-anti-spam-governance.md
import type {
  ArkmeOfficialNotification,
  ArkmeOfficialNotificationPage,
  ArkmeOfficialNotificationRead,
  ArkmeOfficialNotificationSummary,
} from '../official-notification-contract.js'
import { ArkmePluginError, ServiceRuntime, objectValue, stringValue } from './service.js'

const GOVERNANCE_NOTICE_ID_PREFIX = 'govn_'
const COMPOSITE_CURSOR_PREFIX = 'govcursor1:'

const invalid = () =>
  new ArkmePluginError(
    'official-notification-invalid',
    '官方通知数据无效，请重试',
    false,
    502,
  )
function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw invalid()
  return value
}
export function officialNotification(raw: unknown): ArkmeOfficialNotification {
  const item = objectValue(raw)
  if (
    typeof item.id !== 'string' ||
    !/^[a-zA-Z0-9_-]{8,80}$/.test(item.id) ||
    typeof item.title !== 'string' ||
    typeof item.summary !== 'string' ||
    item.status !== 'published'
  )
    throw invalid()
  return {
    id: item.id,
    title: item.title,
    summary: item.summary,
    publishedAtMillis: integer(item.published_at),
    readAtMillis: integer(item.read_at),
    ...(typeof item.body_markdown === 'string'
      ? { bodyMarkdown: item.body_markdown }
      : {}),
  }
}

function summarizeGovernanceMarkdown(markdown: string, fallbackTitle: string): string {
  const firstParagraph = markdown
    .split(/\r?\n\r?\n/u)
    .map(part => part.replace(/[*_`>#~[\]]/gu, '').replace(/\s+/gu, ' ').trim())
    .find(Boolean)
  return (firstParagraph || fallbackTitle).slice(0, 200)
}

export function governanceNoticeAsOfficialNotification(raw: unknown): ArkmeOfficialNotification | undefined {
  const item = objectValue(raw)
  const noticeUid = stringValue(item.notice_uid).trim()
  if (!noticeUid || !/^[a-zA-Z0-9_-]{3,75}$/.test(noticeUid)) return undefined
  const title = stringValue(item.title).trim() || '群聊治理通知'
  const bodyMarkdown = stringValue(item.body_markdown)
  const createdAt = typeof item.created_at === 'number' && Number.isSafeInteger(item.created_at) && item.created_at >= 0
    ? item.created_at
    : 0
  const readAt = typeof item.read_at === 'number' && Number.isSafeInteger(item.read_at) && item.read_at >= 0
    ? item.read_at
    : 0
  return {
    id: `${GOVERNANCE_NOTICE_ID_PREFIX}${noticeUid}`,
    title,
    summary: summarizeGovernanceMarkdown(bodyMarkdown, title),
    bodyMarkdown,
    publishedAtMillis: createdAt,
    readAtMillis: readAt,
  }
}

function isGovernanceNoticeId(id: string): boolean {
  return id.startsWith(GOVERNANCE_NOTICE_ID_PREFIX) && id.length > GOVERNANCE_NOTICE_ID_PREFIX.length
}

function extractGovernanceNoticeUid(id: string): string {
  return id.slice(GOVERNANCE_NOTICE_ID_PREFIX.length)
}

function encodeCompositeOfficialCursor(officialCursor: string, governanceCursor: string): string {
  if (governanceCursor === '') return officialCursor
  return `${COMPOSITE_CURSOR_PREFIX}${Buffer.from(JSON.stringify({ o: officialCursor, g: governanceCursor }), 'utf8').toString('base64url')}`
}

function decodeCompositeOfficialCursor(cursor: string): { officialCursor: string; governanceCursor: string; queryOfficial: boolean; queryGovernance: boolean } {
  if (cursor === '') return { officialCursor: '', governanceCursor: '', queryOfficial: true, queryGovernance: true }
  if (!cursor.startsWith(COMPOSITE_CURSOR_PREFIX)) {
    return { officialCursor: cursor, governanceCursor: '', queryOfficial: true, queryGovernance: false }
  }
  try {
    const parsed = JSON.parse(Buffer.from(cursor.slice(COMPOSITE_CURSOR_PREFIX.length), 'base64url').toString('utf8')) as { o?: unknown; g?: unknown }
    const o = typeof parsed.o === 'string' ? parsed.o : ''
    const g = typeof parsed.g === 'string' ? parsed.g : ''
    if (o === '' && g === '') throw invalid()
    return { officialCursor: o, governanceCursor: g, queryOfficial: o !== '', queryGovernance: g !== '' }
  } catch {
    throw invalid()
  }
}

export function officialSummary(
  raw: unknown,
): ArkmeOfficialNotificationSummary {
  const value = objectValue(raw),
    total = integer(value.total),
    unreadCount = integer(value.unread_count)
  if (unreadCount > total) throw invalid()
  return {
    total,
    unreadCount,
    ...(value.latest == null
      ? {}
      : { latest: officialNotification(value.latest) }),
  }
}
export interface OfficialNotificationServiceOptions {
  readonly includeGovernanceNotices?: boolean
}

export class OfficialNotificationService {
  private readonly governanceCache = new Map<string, ArkmeOfficialNotification>()

  constructor(
    private readonly runtime: ServiceRuntime,
    private readonly options: OfficialNotificationServiceOptions = {},
  ) {}

  private cacheKey(userId: number, id: string): string {
    return `${this.runtime.config.environment}:${userId}:${id}`
  }

  private cachedGovernanceCount(accountPrefix: string): number {
    let count = 0
    for (const key of this.governanceCache.keys()) {
      if (key.startsWith(accountPrefix)) count += 1
    }
    return count
  }

  private rememberGovernanceNotice(userId: number, item: ArkmeOfficialNotification): void {
    const key = this.cacheKey(userId, item.id)
    this.governanceCache.delete(key)
    this.governanceCache.set(key, item)
    while (this.governanceCache.size > 256) {
      const oldest = this.governanceCache.keys().next().value
      if (oldest === undefined) break
      this.governanceCache.delete(oldest)
    }
  }

  private async request(
    operation: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
    accountKey?: string,
    expectedRefreshToken?: string,
  ): Promise<unknown> {
    const session = await this.runtime.requireSession()
    if (
      (accountKey !== undefined &&
        accountKey !== `${this.runtime.config.environment}:${session.userId}`) ||
      (expectedRefreshToken !== undefined &&
        session.refreshToken !== expectedRefreshToken)
    )
      throw new ArkmePluginError(
        'official-notification-account-changed',
        '账号已变化，请重试',
        false,
        409,
      )
    const data = await this.runtime.authenticatedPost<unknown>(
      `/api/v1/official-notifications/${operation}`,
      body,
      session,
      signal,
      {
        lane:
          operation === 'read' || operation === 'read-all'
            ? 'write'
            : 'interactive-read',
      },
    )
    const current = await this.runtime.accountScopedSession()
    if (
      signal?.aborted ||
      current?.userId !== session.userId ||
      current.refreshToken !== session.refreshToken
    )
      throw new ArkmePluginError(
        'official-notification-account-changed',
        '账号已变化，请重试',
        false,
        409,
      )
    return data
  }

  private async requestGovernance(
    operation: 'summary' | 'list' | 'read',
    body: Record<string, unknown>,
    signal?: AbortSignal,
    accountKey?: string,
    expectedRefreshToken?: string,
  ): Promise<{ userId: number; data: Record<string, unknown> } | undefined> {
    if (
      this.options.includeGovernanceNotices !== true ||
      typeof this.runtime.authenticatedChatPost !== 'function'
    ) {
      return undefined
    }
    const session = await this.runtime.requireSession()
    if (
      (accountKey !== undefined &&
        accountKey !== `${this.runtime.config.environment}:${session.userId}`) ||
      (expectedRefreshToken !== undefined &&
        session.refreshToken !== expectedRefreshToken)
    ) {
      throw new ArkmePluginError(
        'official-notification-account-changed',
        '账号已变化，请重试',
        false,
        409,
      )
    }
    try {
      const raw = await this.runtime.authenticatedChatPost<Record<string, unknown>>(
        `/api/v1/chats/governance/notices/${operation}`,
        body,
        session,
        signal,
        { lane: operation === 'read' ? 'write' : 'interactive-read' },
      )
      const current = await this.runtime.accountScopedSession()
      if (
        signal?.aborted ||
        current?.userId !== session.userId ||
        current.refreshToken !== session.refreshToken
      ) {
        throw new ArkmePluginError(
          'official-notification-account-changed',
          '账号已变化，请重试',
          false,
          409,
        )
      }
      return { userId: session.userId, data: objectValue(raw) }
    } catch (error) {
      if (signal?.aborted) throw error
      if (error instanceof ArkmePluginError && error.code === 'official-notification-account-changed') throw error
      return undefined
    }
  }

  async list(
    cursor = '',
    signal?: AbortSignal,
  ): Promise<ArkmeOfficialNotificationPage> {
    return this.runtime.runCompositeOwnerRead(
      'official-notifications',
      { cursor },
      async (readSignal) => {
        if (!this.options.includeGovernanceNotices && cursor.startsWith(COMPOSITE_CURSOR_PREFIX)) {
          throw invalid()
        }
        const decoded = decodeCompositeOfficialCursor(cursor)
        const pinnedSession = this.options.includeGovernanceNotices
          ? await this.runtime.requireSession()
          : undefined
        const pinnedAccountKey = pinnedSession
          ? `${this.runtime.config.environment}:${pinnedSession.userId}`
          : undefined
        const officialRaw = decoded.queryOfficial
          ? await this.request('query', { cursor: decoded.officialCursor, limit: 50 }, readSignal, pinnedAccountKey, pinnedSession?.refreshToken)
          : { items: [], next_cursor: '' }
        const value = objectValue(officialRaw)
        if (
          !Array.isArray(value.items) ||
          typeof value.next_cursor !== 'string' ||
          (decoded.officialCursor !== '' && decoded.officialCursor === value.next_cursor)
        )
          throw invalid()
        const officialItems = value.items.map(officialNotification)
        const governanceResult = decoded.queryGovernance
          ? await this.requestGovernance('list', { cursor: decoded.governanceCursor, limit: 50 }, readSignal, pinnedAccountKey, pinnedSession?.refreshToken)
          : undefined
        const governanceItems: ArkmeOfficialNotification[] = []
        let governanceNextCursor = ''
        if (governanceResult && Array.isArray(governanceResult.data.items)) {
          for (const entry of governanceResult.data.items) {
            const mapped = governanceNoticeAsOfficialNotification(entry)
            if (mapped) {
              this.rememberGovernanceNotice(governanceResult.userId, mapped)
              governanceItems.push(mapped)
            }
          }
          const rawGovNext = stringValue(governanceResult.data.next_cursor).trim()
          if (governanceResult.data.has_more === true && rawGovNext !== '' && rawGovNext !== decoded.governanceCursor) {
            governanceNextCursor = rawGovNext
          }
        }
        const merged = governanceItems.length === 0
          ? officialItems
          : [...officialItems, ...governanceItems].sort(
            (a, b) => b.publishedAtMillis - a.publishedAtMillis || b.id.localeCompare(a.id),
          )
        const nextCursor = encodeCompositeOfficialCursor(value.next_cursor, governanceNextCursor)
        if (cursor !== '' && cursor === nextCursor) throw invalid()
        return {
          items: merged,
          nextCursor,
        }
      },
      signal,
    )
  }
  async summary(
    signal?: AbortSignal,
  ): Promise<ArkmeOfficialNotificationSummary> {
    const pinnedSession = this.options.includeGovernanceNotices
      ? await this.runtime.requireSession()
      : undefined
    const pinnedAccountKey = pinnedSession
      ? `${this.runtime.config.environment}:${pinnedSession.userId}`
      : undefined
    const base = officialSummary(
      await this.request('summary', {}, signal, pinnedAccountKey, pinnedSession?.refreshToken),
    )
    const governanceResult = await this.requestGovernance(
      'summary',
      {},
      signal,
      pinnedAccountKey,
      pinnedSession?.refreshToken,
    )
    if (!governanceResult) return base
    const govUnread = typeof governanceResult.data.unread_count === 'number'
      && Number.isSafeInteger(governanceResult.data.unread_count)
      && governanceResult.data.unread_count >= 0
      ? governanceResult.data.unread_count
      : 0
    const govTotal = Math.max(
      govUnread,
      this.cachedGovernanceCount(`${this.runtime.config.environment}:${governanceResult.userId}:`),
    )
    if (govTotal === 0) return base
    return {
      ...base,
      total: base.total + govTotal,
      unreadCount: base.unreadCount + govUnread,
    }
  }
  async detail(
    id: string,
    signal?: AbortSignal,
  ): Promise<ArkmeOfficialNotification> {
    if (!isGovernanceNoticeId(id)) {
      return officialNotification(await this.request('detail', { id }, signal))
    }
    if (!this.options.includeGovernanceNotices) {
      throw new ArkmePluginError('official-notification-not-found', '官方通知不存在或已不可用', false, 404)
    }
    const session = await this.runtime.requireSession()
    const pinnedAccountKey = `${this.runtime.config.environment}:${session.userId}`
    const cached = this.governanceCache.get(this.cacheKey(session.userId, id))
    if (cached) return cached
    let cursor = ''
    for (let pageIndex = 0; pageIndex < 20; pageIndex++) {
      const result = await this.requestGovernance('list', { cursor, limit: 50 }, signal, pinnedAccountKey, session.refreshToken)
      if (!result || !Array.isArray(result.data.items)) break
      for (const entry of result.data.items) {
        const mapped = governanceNoticeAsOfficialNotification(entry)
        if (mapped) {
          this.rememberGovernanceNotice(result.userId, mapped)
          if (mapped.id === id) return mapped
        }
      }
      const next = stringValue(result.data.next_cursor).trim()
      if (result.data.has_more !== true || next === '' || next === cursor) break
      cursor = next
    }
    throw new ArkmePluginError('official-notification-not-found', '官方通知不存在或已不可用', false, 404)
  }
  async read(
    input: ArkmeOfficialNotificationRead,
    signal?: AbortSignal,
  ): Promise<ArkmeOfficialNotificationSummary> {
    if (
      typeof input.accountKey !== 'string' ||
      input.accountKey === '' ||
      (input.all === true
        ? input.ids !== undefined
        : !Array.isArray(input.ids) ||
          input.ids.length < 1 ||
          input.ids.length > 100)
    )
      throw invalid()
    try {
      if (input.all === true) {
        const [baseRaw, govRead] = await Promise.all([
          this.request('read-all', {}, signal, input.accountKey),
          this.requestGovernance('read', { notice_uids: [], read_all: true }, signal, input.accountKey),
        ])
        const base = officialSummary(baseRaw)
        if (govRead) {
          for (const [key, item] of this.governanceCache) {
            if (key.startsWith(`${input.accountKey}:`) && item.readAtMillis === 0) {
              this.governanceCache.set(key, { ...item, readAtMillis: Date.now() })
            }
          }
        }
        const govUnread = govRead && typeof govRead.data.unread_count === 'number'
          && Number.isSafeInteger(govRead.data.unread_count) && govRead.data.unread_count >= 0
          ? govRead.data.unread_count
          : 0
        const govTotal = Math.max(govUnread, this.cachedGovernanceCount(`${input.accountKey}:`))
        return govTotal > 0
          ? { ...base, total: base.total + govTotal, unreadCount: base.unreadCount + govUnread }
          : base
      }
      const ids = input.ids!
      const regularIds = ids.filter(id => !isGovernanceNoticeId(id))
      const governanceUids = ids.filter(isGovernanceNoticeId).map(extractGovernanceNoticeUid)
      const [baseRaw, govRead] = await Promise.all([
        regularIds.length > 0
          ? this.request('read', { ids: regularIds }, signal, input.accountKey)
          : this.request('summary', {}, signal, input.accountKey),
        governanceUids.length > 0
          ? this.requestGovernance('read', { notice_uids: governanceUids, read_all: false }, signal, input.accountKey)
          : this.requestGovernance('summary', {}, signal, input.accountKey),
      ])
      const base = officialSummary(baseRaw)
      if (governanceUids.length > 0 && govRead) {
        const now = Date.now()
        for (const id of ids.filter(isGovernanceNoticeId)) {
          const key = `${input.accountKey}:${id}`
          const existing = this.governanceCache.get(key)
          if (existing && existing.readAtMillis === 0) {
            this.governanceCache.set(key, { ...existing, readAtMillis: now })
          }
        }
      }
      const govUnread = govRead && typeof govRead.data.unread_count === 'number'
        && Number.isSafeInteger(govRead.data.unread_count) && govRead.data.unread_count >= 0
        ? govRead.data.unread_count
        : 0
      const govTotal = Math.max(govUnread, this.cachedGovernanceCount(`${input.accountKey}:`))
      return govTotal > 0
        ? { ...base, total: base.total + govTotal, unreadCount: base.unreadCount + govUnread }
        : base
    } finally {
      const session = await this.runtime.accountScopedSession()
      if (session)
        this.runtime.invalidateKey(
          this.runtime.requestScope(session.userId),
          'owner-read:official-notifications:',
        )
    }
  }
}
