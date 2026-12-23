// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：桌面端团队通道本地缓存秒出与失效围栏契约)
import type { DatabaseSync } from 'node:sqlite'
import type { TeamMessage, TeamSide, TeamTimeline } from './team-app-contract.js'

const MAX_CONVERSATIONS_PER_ACCOUNT = 100
const MAX_MESSAGES_PER_PAGE = 50
const MAX_ENTRY_BYTES = 256 * 1024
const MAX_TOTAL_BYTES_PER_ACCOUNT = 8 * 1024 * 1024

export type TeamTimelineInvalidationMode = 'stale' | 'evict' | 'deny'

export interface CachedTeamTimelineRecord {
  page: TeamTimeline
  stale: boolean
  updatedAtMillis: number
}

function rewriteMediaUrl(url: string, fromRoutePath: string, toRoutePath: string): string {
  if (!fromRoutePath || fromRoutePath === toRoutePath) return url
  const oldPrefix = `${fromRoutePath}/team/media?`
  if (url.startsWith(oldPrefix)) {
    return `${toRoutePath}/team/media?${url.slice(oldPrefix.length)}`
  }
  return url
}

function normalizeMessageMedia(message: TeamMessage, fromRoutePath: string, toRoutePath: string): TeamMessage {
  if (!fromRoutePath || fromRoutePath === toRoutePath) return message
  const media = message.media.map(item => ({
    ...item,
    url: rewriteMediaUrl(item.url, fromRoutePath, toRoutePath),
  }))
  const reply = message.reply
    ? {
        ...message.reply,
        ...(message.reply.media
          ? {
              media: message.reply.media.map(item => ({
                ...item,
                url: rewriteMediaUrl(item.url, fromRoutePath, toRoutePath),
              })),
            }
          : {}),
      }
    : undefined
  return {
    ...message,
    media,
    ...(reply ? { reply } : {}),
  }
}

function normalizeCachedTimeline(page: TeamTimeline, fromRoutePath: string, toRoutePath: string): TeamTimeline {
  if (!fromRoutePath || fromRoutePath === toRoutePath) return page
  return {
    ...page,
    messages: page.messages.map(message => normalizeMessageMedia(message, fromRoutePath, toRoutePath)),
  }
}

function preparePersistableTimeline(page: TeamTimeline): { json: string; bytes: number } | undefined {
  const { cache: _ignoredCache, ...base } = page
  let messages = base.messages
  let hasMore = base.hasMore
  let beforeSeq = base.beforeSeq
  if (messages.length > MAX_MESSAGES_PER_PAGE) {
    messages = messages.slice(-MAX_MESSAGES_PER_PAGE)
    hasMore = true
    beforeSeq = messages[0]?.seq ?? beforeSeq
  }
  for (;;) {
    const candidate: TeamTimeline = {
      ...base,
      messages,
      hasMore,
      beforeSeq,
    }
    const json = JSON.stringify(candidate)
    const bytes = Buffer.byteLength(json, 'utf8')
    if (bytes <= MAX_ENTRY_BYTES) return { json, bytes }
    if (messages.length <= 1) return undefined
    const nextLength = Math.max(1, Math.floor(messages.length / 2))
    messages = messages.slice(-nextLength)
    hasMore = true
    beforeSeq = messages[0]?.seq ?? beforeSeq
  }
}

function isValidPersistedTimeline(value: unknown): value is TeamTimeline {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as Partial<TeamTimeline>
  return Boolean(
    candidate.conversation
    && typeof candidate.conversation === 'object'
    && typeof candidate.conversation.ref === 'string'
    && typeof candidate.conversation.key === 'string'
    && (candidate.conversation.side === 'team' || candidate.conversation.side === 'external')
    && Array.isArray(candidate.messages)
    && typeof candidate.hasMore === 'boolean'
    && typeof candidate.beforeSeq === 'number',
  )
}

/**
 * Bounded, account- and side-isolated SQLite cache for Team DM latest timeline pages.
 * Reads perform zero SQLite writes; monotonic tickets fence stale network writes against
 * newer recalls, deletions, edits, and access revocations.
 */
export class TeamTimelineCache {
  constructor(
    private readonly db: DatabaseSync,
    private readonly transaction: (work: () => void) => void,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS team_timeline_clock (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        ticket INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO team_timeline_clock (id, ticket) VALUES (1, 0);
      CREATE TABLE IF NOT EXISTS team_timeline_pages (
        environment TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        conversation_uid TEXT NOT NULL,
        side TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        payload_bytes INTEGER NOT NULL,
        route_path TEXT NOT NULL,
        ticket INTEGER NOT NULL,
        stale INTEGER NOT NULL DEFAULT 0,
        updated_at_millis INTEGER NOT NULL,
        PRIMARY KEY (environment, user_id, conversation_uid, side)
      );
      CREATE INDEX IF NOT EXISTS team_timeline_pages_lru
        ON team_timeline_pages (environment, user_id, updated_at_millis ASC);
      CREATE TABLE IF NOT EXISTS team_timeline_fences (
        environment TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        conversation_uid TEXT NOT NULL,
        side TEXT NOT NULL,
        fence_ticket INTEGER NOT NULL,
        denied INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (environment, user_id, conversation_uid, side)
      );
    `)
  }

  private nextTicket(): number {
    const row = this.db.prepare(
      'UPDATE team_timeline_clock SET ticket = ticket + 1 WHERE id = 1 RETURNING ticket',
    ).get() as { ticket: number } | undefined
    return Number(row?.ticket ?? 1)
  }

  reserve(): number {
    let ticket = 0
    this.transaction(() => {
      ticket = this.nextTicket()
    })
    return ticket
  }

  /** Pure read-only lookup: performs zero SQLite writes. */
  read(
    environment: string,
    userId: number,
    conversationUid: string,
    side: TeamSide,
    currentRoutePath: string,
  ): CachedTeamTimelineRecord | undefined {
    if (!environment || !Number.isSafeInteger(userId) || userId <= 0 || !conversationUid) return undefined
    const fence = this.db.prepare(
      'SELECT denied FROM team_timeline_fences WHERE environment = ? AND user_id = ? AND conversation_uid = ? AND side = ?',
    ).get(environment, userId, conversationUid, side) as { denied: number } | undefined
    if (fence?.denied === 1) return undefined
    const row = this.db.prepare(
      `SELECT payload_json, route_path, stale, updated_at_millis
       FROM team_timeline_pages
       WHERE environment = ? AND user_id = ? AND conversation_uid = ? AND side = ?`,
    ).get(environment, userId, conversationUid, side) as {
      payload_json: string
      route_path: string
      stale: number
      updated_at_millis: number
    } | undefined
    if (!row) return undefined
    let parsed: unknown
    try { parsed = JSON.parse(row.payload_json) }
    catch { return undefined }
    if (!isValidPersistedTimeline(parsed)) return undefined
    return {
      page: normalizeCachedTimeline(parsed, row.route_path, currentRoutePath),
      stale: row.stale === 1,
      updatedAtMillis: Number(row.updated_at_millis),
    }
  }

  write(
    environment: string,
    userId: number,
    conversationUid: string,
    side: TeamSide,
    ticket: number,
    routePath: string,
    page: TeamTimeline,
  ): boolean {
    if (!environment || !Number.isSafeInteger(userId) || userId <= 0 || !conversationUid) return false
    const encoded = preparePersistableTimeline(page)
    if (!encoded) return false
    let written = false
    const now = Date.now()
    this.transaction(() => {
      const fence = this.db.prepare(
        'SELECT fence_ticket FROM team_timeline_fences WHERE environment = ? AND user_id = ? AND conversation_uid = ? AND side = ?',
      ).get(environment, userId, conversationUid, side) as { fence_ticket: number } | undefined
      if (fence && Number(fence.fence_ticket) > ticket) return
      const existing = this.db.prepare(
        'SELECT ticket FROM team_timeline_pages WHERE environment = ? AND user_id = ? AND conversation_uid = ? AND side = ?',
      ).get(environment, userId, conversationUid, side) as { ticket: number } | undefined
      if (existing && Number(existing.ticket) > ticket) return

      this.db.prepare(
        `INSERT INTO team_timeline_fences (environment, user_id, conversation_uid, side, fence_ticket, denied)
         VALUES (?, ?, ?, ?, ?, 0)
         ON CONFLICT (environment, user_id, conversation_uid, side)
         DO UPDATE SET fence_ticket = MAX(fence_ticket, excluded.fence_ticket), denied = 0`,
      ).run(environment, userId, conversationUid, side, ticket)

      this.db.prepare(
        `INSERT INTO team_timeline_pages (
           environment, user_id, conversation_uid, side,
           payload_json, payload_bytes, route_path, ticket, stale, updated_at_millis
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
         ON CONFLICT (environment, user_id, conversation_uid, side)
         DO UPDATE SET
           payload_json = excluded.payload_json,
           payload_bytes = excluded.payload_bytes,
           route_path = excluded.route_path,
           ticket = excluded.ticket,
           stale = 0,
           updated_at_millis = excluded.updated_at_millis`,
      ).run(environment, userId, conversationUid, side, encoded.json, encoded.bytes, routePath, ticket, now)

      this.evictOverflow(environment, userId)
      written = true
    })
    return written
  }

  invalidate(
    environment: string,
    userId: number,
    conversationUid: string,
    side: TeamSide | undefined,
    mode: TeamTimelineInvalidationMode,
  ): void {
    if (!environment || !Number.isSafeInteger(userId) || userId <= 0 || !conversationUid) return
    const sides: readonly TeamSide[] = side ? [side] : ['team', 'external']
    this.transaction(() => {
      const fenceTicket = this.nextTicket()
      const upsertFence = this.db.prepare(
        `INSERT INTO team_timeline_fences (environment, user_id, conversation_uid, side, fence_ticket, denied)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (environment, user_id, conversation_uid, side)
         DO UPDATE SET
           fence_ticket = MAX(fence_ticket, excluded.fence_ticket),
           denied = CASE WHEN excluded.denied = 1 THEN 1 ELSE team_timeline_fences.denied END`,
      )
      const markStale = this.db.prepare(
        'UPDATE team_timeline_pages SET stale = 1 WHERE environment = ? AND user_id = ? AND conversation_uid = ? AND side = ?',
      )
      const deletePage = this.db.prepare(
        'DELETE FROM team_timeline_pages WHERE environment = ? AND user_id = ? AND conversation_uid = ? AND side = ?',
      )
      for (const targetSide of sides) {
        upsertFence.run(environment, userId, conversationUid, targetSide, fenceTicket, mode === 'deny' ? 1 : 0)
        if (mode === 'stale') {
          markStale.run(environment, userId, conversationUid, targetSide)
        } else {
          deletePage.run(environment, userId, conversationUid, targetSide)
        }
      }
    })
  }

  invalidateAccount(environment: string, userId: number, mode: 'evict' | 'deny' = 'evict'): void {
    if (!environment || !Number.isSafeInteger(userId) || userId <= 0) return
    this.transaction(() => {
      const fenceTicket = this.nextTicket()
      if (mode === 'deny') {
        this.db.prepare(
          `INSERT INTO team_timeline_fences (environment, user_id, conversation_uid, side, fence_ticket, denied)
           SELECT environment, user_id, conversation_uid, side, ?, 1
           FROM team_timeline_pages
           WHERE environment = ? AND user_id = ?
           ON CONFLICT (environment, user_id, conversation_uid, side)
           DO UPDATE SET fence_ticket = MAX(fence_ticket, excluded.fence_ticket), denied = 1`,
        ).run(fenceTicket, environment, userId)
        this.db.prepare(
          'UPDATE team_timeline_fences SET fence_ticket = MAX(fence_ticket, ?), denied = 1 WHERE environment = ? AND user_id = ?',
        ).run(fenceTicket, environment, userId)
      } else {
        this.db.prepare(
          `INSERT INTO team_timeline_fences (environment, user_id, conversation_uid, side, fence_ticket, denied)
           SELECT environment, user_id, conversation_uid, side, ?, 0
           FROM team_timeline_pages
           WHERE environment = ? AND user_id = ?
           ON CONFLICT (environment, user_id, conversation_uid, side)
           DO UPDATE SET fence_ticket = MAX(fence_ticket, excluded.fence_ticket)`,
        ).run(fenceTicket, environment, userId)
        this.db.prepare(
          'UPDATE team_timeline_fences SET fence_ticket = MAX(fence_ticket, ?) WHERE environment = ? AND user_id = ?',
        ).run(fenceTicket, environment, userId)
      }
      this.db.prepare(
        'DELETE FROM team_timeline_pages WHERE environment = ? AND user_id = ?',
      ).run(environment, userId)
    })
  }

  private evictOverflow(environment: string, userId: number): void {
    const stats = this.db.prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(payload_bytes), 0) AS bytes
       FROM team_timeline_pages
       WHERE environment = ? AND user_id = ?`,
    ).get(environment, userId) as { count: number; bytes: number } | undefined
    let count = Number(stats?.count ?? 0)
    let bytes = Number(stats?.bytes ?? 0)
    if (count <= MAX_CONVERSATIONS_PER_ACCOUNT && bytes <= MAX_TOTAL_BYTES_PER_ACCOUNT) return
    const candidates = this.db.prepare(
      `SELECT conversation_uid, side, payload_bytes
       FROM team_timeline_pages
       WHERE environment = ? AND user_id = ?
       ORDER BY updated_at_millis ASC`,
    ).all(environment, userId) as Array<{ conversation_uid: string; side: string; payload_bytes: number }>
    const del = this.db.prepare(
      'DELETE FROM team_timeline_pages WHERE environment = ? AND user_id = ? AND conversation_uid = ? AND side = ?',
    )
    for (const row of candidates) {
      if (count <= MAX_CONVERSATIONS_PER_ACCOUNT && bytes <= MAX_TOTAL_BYTES_PER_ACCOUNT) break
      del.run(environment, userId, row.conversation_uid, row.side)
      count -= 1
      bytes -= Number(row.payload_bytes)
    }
  }
}
