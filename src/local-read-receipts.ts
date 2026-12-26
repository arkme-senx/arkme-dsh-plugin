// PARITY_SPEC: docs/feature-parity/chat-read-receipt-sync-and-local-cache.md
import type { DatabaseSync } from 'node:sqlite'
import type { ArkmeMessageReadReceiptSummary } from './types.js'
import type { TeamReceiptCounts, TeamSide } from './team-app-contract.js'

const MAX_DM_WATERMARKS_PER_ACCOUNT = 2_000
const MAX_CHAT_SNAPSHOTS_PER_ACCOUNT = 5_000
const MAX_TEAM_META_PER_ACCOUNT = 500
const MAX_TEAM_MESSAGES_PER_ACCOUNT = 5_000

export interface LocalChatReadReceiptQueryItem {
  readonly itemUid: string
  readonly sequence: number
}

export interface LocalChatReadReceiptSnapshotResult {
  readonly directPeerReadSequence?: number
  readonly summaries: ArkmeMessageReadReceiptSummary[]
}

export interface LocalTeamReceiptMetaSnapshot {
  readonly teamSeenSeq: number
  readonly visitorReadSeq: number
  readonly lastSeq: number
  readonly myReadSeq: number
  readonly unread: number
  readonly revision: number
  readonly updatedAtMillis: number
}

export interface LocalTeamReceiptMessageEntry {
  readonly messageUid: string
  readonly sequence: number
  readonly teamRead?: boolean
  readonly visitorRead?: boolean
  readonly summary?: TeamReceiptCounts
  readonly updatedAtMillis: number
}

export interface LocalTeamReceiptSnapshotResult {
  readonly meta?: LocalTeamReceiptMetaSnapshot
  readonly items: LocalTeamReceiptMessageEntry[]
}

function validPositiveInt(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function validNonNegInt(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function normalizedStatus(readCount: number, unreadCount: number, totalMemberCount: number): ArkmeMessageReadReceiptSummary['status'] {
  if (totalMemberCount <= 0) return 'unread'
  if (unreadCount <= 0) return 'read'
  if (readCount <= 0) return 'unread'
  return 'partially_read'
}

/**
 * Bounded, account- and environment-isolated SQLite cache for IM read receipts
 * across Direct Chats (monotonic peer read watermark + unread snapshots),
 * Group Chats / Team Delegated Groups (scoped aggregate summary snapshots),
 * and Team Channels (conversation meta + per-message aggregate counts).
 *
 * Guardrails:
 * 1. Pure read-only hot paths: read* methods NEVER perform SQLite writes.
 * 2. Zero member PII on disk: stores only aggregate counts & sequence watermarks.
 * 3. Fail-closed purge helpers on logout, account switch, revocation, recall, or privacy lock.
 */
export class LocalReadReceiptCache {
  constructor(
    private readonly db: DatabaseSync,
    private readonly transaction: (work: () => void) => void,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_read_watermarks (
        environment TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        chat_session_uid TEXT NOT NULL,
        peer_read_seq INTEGER NOT NULL,
        updated_at_millis INTEGER NOT NULL,
        PRIMARY KEY (environment, user_id, chat_session_uid)
      );
      CREATE INDEX IF NOT EXISTS chat_read_watermarks_lru
        ON chat_read_watermarks (environment, user_id, updated_at_millis ASC);

      CREATE TABLE IF NOT EXISTS chat_read_receipt_snapshots (
        environment TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        scope_key TEXT NOT NULL,
        chat_session_uid TEXT NOT NULL,
        record_uid TEXT NOT NULL,
        seq INTEGER NOT NULL,
        read_count INTEGER NOT NULL,
        unread_count INTEGER NOT NULL,
        total_member_count INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('read', 'unread', 'partially_read')),
        updated_at_millis INTEGER NOT NULL,
        PRIMARY KEY (environment, user_id, scope_key, record_uid, seq)
      );
      CREATE INDEX IF NOT EXISTS chat_read_receipt_snapshots_session
        ON chat_read_receipt_snapshots (environment, user_id, chat_session_uid);
      CREATE INDEX IF NOT EXISTS chat_read_receipt_snapshots_lru
        ON chat_read_receipt_snapshots (environment, user_id, updated_at_millis ASC);

      CREATE TABLE IF NOT EXISTS team_read_receipt_clock (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        ticket INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO team_read_receipt_clock (id, ticket) VALUES (1, 0);

      CREATE TABLE IF NOT EXISTS team_read_receipt_meta (
        environment TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        conversation_uid TEXT NOT NULL,
        side TEXT NOT NULL CHECK (side IN ('team', 'external')),
        team_seen_seq INTEGER NOT NULL DEFAULT 0,
        visitor_read_seq INTEGER NOT NULL DEFAULT 0,
        last_seq INTEGER NOT NULL DEFAULT 0,
        my_read_seq INTEGER NOT NULL DEFAULT 0,
        unread INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 0,
        fence_ticket INTEGER NOT NULL DEFAULT 0,
        denied INTEGER NOT NULL DEFAULT 0,
        updated_at_millis INTEGER NOT NULL,
        PRIMARY KEY (environment, user_id, conversation_uid, side)
      );
      CREATE INDEX IF NOT EXISTS team_read_receipt_meta_lru
        ON team_read_receipt_meta (environment, user_id, updated_at_millis ASC);

      CREATE TABLE IF NOT EXISTS team_read_receipt_messages (
        environment TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        conversation_uid TEXT NOT NULL,
        side TEXT NOT NULL CHECK (side IN ('team', 'external')),
        message_uid TEXT NOT NULL,
        seq INTEGER NOT NULL DEFAULT 0,
        team_read INTEGER,
        visitor_read INTEGER,
        read_count INTEGER,
        unread_count INTEGER,
        total_count INTEGER,
        updated_at_millis INTEGER NOT NULL,
        PRIMARY KEY (environment, user_id, conversation_uid, side, message_uid)
      );
      CREATE INDEX IF NOT EXISTS team_read_receipt_messages_lru
        ON team_read_receipt_messages (environment, user_id, updated_at_millis ASC);
    `)
    this.transaction(() => {
      const metaCols = this.db.prepare('PRAGMA table_info(team_read_receipt_meta)').all() as unknown as Array<{ name: string }>
      if (!metaCols.some(col => col.name === 'fence_ticket')) {
        this.db.exec('ALTER TABLE team_read_receipt_meta ADD COLUMN fence_ticket INTEGER NOT NULL DEFAULT 0')
      }
    })
  }

  private nextTeamTicket(): number {
    const row = this.db.prepare(
      'UPDATE team_read_receipt_clock SET ticket = ticket + 1 WHERE id = 1 RETURNING ticket',
    ).get() as { ticket: number } | undefined
    return Number(row?.ticket ?? 1)
  }

  /** Reserve a monotonic fence ticket before issuing a network Team receipt/timeline read. */
  reserveTeamReceiptTicket(): number {
    let ticket = 0
    this.transaction(() => {
      ticket = this.nextTeamTicket()
    })
    return ticket
  }

  /** Pure read-only lookup: performs zero SQLite writes. */
  readDirectPeerWatermark(environment: string, userId: number, chatSessionUid: string): number | undefined {
    const uid = chatSessionUid.trim()
    if (!environment || !validPositiveInt(userId) || uid === '') return undefined
    const row = this.db.prepare(
      `SELECT peer_read_seq FROM chat_read_watermarks
       WHERE environment = ? AND user_id = ? AND chat_session_uid = ?`,
    ).get(environment, userId, uid) as { peer_read_seq: number } | undefined
    if (!row) return undefined
    const seq = Number(row.peer_read_seq)
    return validPositiveInt(seq) ? seq : undefined
  }

  /** Pure read-only lookup for DM or Group chat summaries: performs zero SQLite writes. */
  readChatReceipts(
    environment: string,
    userId: number,
    options: {
      readonly conversationKind: 'private_chat' | 'group_chat'
      readonly chatSessionUid: string
      readonly scopeKey: string
      readonly items: readonly LocalChatReadReceiptQueryItem[]
      readonly visibleFromSeq?: number
    },
  ): LocalChatReadReceiptSnapshotResult {
    const uid = options.chatSessionUid.trim()
    const scopeKey = options.scopeKey.trim()
    if (!environment || !validPositiveInt(userId) || uid === '' || scopeKey === '' || options.items.length === 0) {
      return { summaries: [] }
    }
    const floor = validPositiveInt(options.visibleFromSeq) ? options.visibleFromSeq : 0
    const directPeerReadSequence = options.conversationKind === 'private_chat'
      ? this.readDirectPeerWatermark(environment, userId, uid)
      : undefined
    const summaries: ArkmeMessageReadReceiptSummary[] = []
    const selectStmt = this.db.prepare(
      `SELECT read_count, unread_count, total_member_count, status
       FROM chat_read_receipt_snapshots
       WHERE environment = ? AND user_id = ? AND scope_key = ? AND record_uid = ? AND seq = ?`,
    )
    const seen = new Set<string>()
    for (const item of options.items) {
      const recordUid = item.itemUid.trim()
      if (recordUid === '' || !validPositiveInt(item.sequence)) continue
      if (floor > 0 && item.sequence < floor) continue
      const dedupeKey = `${recordUid}\0${item.sequence}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      if (options.conversationKind === 'private_chat' && directPeerReadSequence !== undefined && item.sequence <= directPeerReadSequence) {
        summaries.push({
          itemUid: recordUid,
          sequence: item.sequence,
          readCount: 1,
          unreadCount: 0,
          totalMemberCount: 1,
          status: 'read',
        })
        continue
      }
      const row = selectStmt.get(environment, userId, scopeKey, recordUid, item.sequence) as {
        read_count: number
        unread_count: number
        total_member_count: number
        status: ArkmeMessageReadReceiptSummary['status']
      } | undefined
      if (!row) continue
      const readCount = Number(row.read_count)
      const unreadCount = Number(row.unread_count)
      const totalMemberCount = Number(row.total_member_count)
      if (!validNonNegInt(readCount) || !validNonNegInt(unreadCount) || !validNonNegInt(totalMemberCount)
        || readCount + unreadCount !== totalMemberCount) {
        continue
      }
      summaries.push({
        itemUid: recordUid,
        sequence: item.sequence,
        readCount,
        unreadCount,
        totalMemberCount,
        status: normalizedStatus(readCount, unreadCount, totalMemberCount),
      })
    }
    return {
      ...(directPeerReadSequence === undefined ? {} : { directPeerReadSequence }),
      summaries,
    }
  }

  /** Monotonically advance DM peer read watermark (1 row per DM). */
  bumpDirectPeerWatermark(environment: string, userId: number, chatSessionUid: string, peerReadSeq: number, now = Date.now()): void {
    const uid = chatSessionUid.trim()
    if (!environment || !validPositiveInt(userId) || uid === '' || !validPositiveInt(peerReadSeq)) return
    this.transaction(() => {
      this.db.prepare(
        `INSERT INTO chat_read_watermarks (environment, user_id, chat_session_uid, peer_read_seq, updated_at_millis)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (environment, user_id, chat_session_uid)
         DO UPDATE SET
           peer_read_seq = MAX(peer_read_seq, excluded.peer_read_seq),
           updated_at_millis = excluded.updated_at_millis`,
      ).run(environment, userId, uid, peerReadSeq, now)
      // Remove redundant per-message DM snapshots now covered by the watermark.
      this.db.prepare(
        `DELETE FROM chat_read_receipt_snapshots
         WHERE environment = ? AND user_id = ? AND scope_key = ? AND chat_session_uid = ? AND seq <= ?`,
      ).run(environment, userId, uid, uid, peerReadSeq)
      this.evictDirectWatermarks(environment, userId)
    })
  }

  /** Persist server-authoritative DM/Group summaries (server full-overwrite for group counts). */
  writeChatSummaries(
    environment: string,
    userId: number,
    options: {
      readonly conversationKind: 'private_chat' | 'group_chat'
      readonly chatSessionUid: string
      readonly scopeKey: string
      readonly summaries: readonly ArkmeMessageReadReceiptSummary[]
    },
    now = Date.now(),
  ): void {
    const uid = options.chatSessionUid.trim()
    const scopeKey = options.scopeKey.trim()
    if (!environment || !validPositiveInt(userId) || uid === '' || scopeKey === '' || options.summaries.length === 0) return
    this.transaction(() => {
      let maxDirectReadSeq = 0
      const upsertStmt = this.db.prepare(
        `INSERT INTO chat_read_receipt_snapshots (
           environment, user_id, scope_key, chat_session_uid, record_uid, seq,
           read_count, unread_count, total_member_count, status, updated_at_millis
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (environment, user_id, scope_key, record_uid, seq)
         DO UPDATE SET
           chat_session_uid = excluded.chat_session_uid,
           read_count = excluded.read_count,
           unread_count = excluded.unread_count,
           total_member_count = excluded.total_member_count,
           status = excluded.status,
           updated_at_millis = excluded.updated_at_millis`,
      )
      for (const summary of options.summaries) {
        const recordUid = summary.itemUid.trim()
        if (recordUid === '' || !validPositiveInt(summary.sequence)) continue
        if (!validNonNegInt(summary.readCount) || !validNonNegInt(summary.unreadCount)
          || !validNonNegInt(summary.totalMemberCount)
          || summary.readCount + summary.unreadCount !== summary.totalMemberCount) {
          continue
        }
        if (options.conversationKind === 'private_chat' && summary.totalMemberCount === 1 && summary.unreadCount === 0 && summary.readCount === 1) {
          maxDirectReadSeq = Math.max(maxDirectReadSeq, summary.sequence)
          continue
        }
        if (summary.totalMemberCount === 0 && options.conversationKind === 'private_chat') {
          continue
        }
        upsertStmt.run(
          environment,
          userId,
          scopeKey,
          uid,
          recordUid,
          summary.sequence,
          summary.readCount,
          summary.unreadCount,
          summary.totalMemberCount,
          normalizedStatus(summary.readCount, summary.unreadCount, summary.totalMemberCount),
          now,
        )
      }
      if (maxDirectReadSeq > 0) {
        this.db.prepare(
          `INSERT INTO chat_read_watermarks (environment, user_id, chat_session_uid, peer_read_seq, updated_at_millis)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (environment, user_id, chat_session_uid)
           DO UPDATE SET
             peer_read_seq = MAX(peer_read_seq, excluded.peer_read_seq),
             updated_at_millis = excluded.updated_at_millis`,
        ).run(environment, userId, uid, maxDirectReadSeq, now)
        this.db.prepare(
          `DELETE FROM chat_read_receipt_snapshots
           WHERE environment = ? AND user_id = ? AND scope_key = ? AND chat_session_uid = ? AND seq <= ?`,
        ).run(environment, userId, scopeKey, uid, maxDirectReadSeq)
        this.evictDirectWatermarks(environment, userId)
      }
      this.evictChatSnapshots(environment, userId)
    })
  }

  /** Pure read-only lookup for Team Channel receipts: performs zero SQLite writes. */
  readTeamReceipts(
    environment: string,
    userId: number,
    conversationUid: string,
    side: TeamSide,
    messageUids?: readonly string[],
  ): LocalTeamReceiptSnapshotResult {
    const uid = conversationUid.trim()
    if (!environment || !validPositiveInt(userId) || uid === '') return { items: [] }
    const metaRow = this.db.prepare(
      `SELECT team_seen_seq, visitor_read_seq, last_seq, my_read_seq, unread, revision, denied, updated_at_millis
       FROM team_read_receipt_meta
       WHERE environment = ? AND user_id = ? AND conversation_uid = ? AND side = ?`,
    ).get(environment, userId, uid, side) as {
      team_seen_seq: number
      visitor_read_seq: number
      last_seq: number
      my_read_seq: number
      unread: number
      revision: number
      denied: number
      updated_at_millis: number
    } | undefined
    if (metaRow?.denied === 1) return { items: [] }

    const meta: LocalTeamReceiptMetaSnapshot | undefined = metaRow ? {
      teamSeenSeq: Math.max(0, Number(metaRow.team_seen_seq)),
      visitorReadSeq: Math.max(0, Number(metaRow.visitor_read_seq)),
      lastSeq: Math.max(0, Number(metaRow.last_seq)),
      myReadSeq: Math.max(0, Number(metaRow.my_read_seq)),
      unread: Math.max(0, Number(metaRow.unread)),
      revision: Math.max(0, Number(metaRow.revision)),
      updatedAtMillis: Math.max(0, Number(metaRow.updated_at_millis)),
    } : undefined

    const items: LocalTeamReceiptMessageEntry[] = []
    if (messageUids !== undefined) {
      const stmt = this.db.prepare(
        `SELECT message_uid, seq, team_read, visitor_read, read_count, unread_count, total_count, updated_at_millis
         FROM team_read_receipt_messages
         WHERE environment = ? AND user_id = ? AND conversation_uid = ? AND side = ? AND message_uid = ?`,
      )
      const seen = new Set<string>()
      for (const rawUid of messageUids) {
        const messageUid = rawUid.trim()
        if (messageUid === '' || seen.has(messageUid)) continue
        seen.add(messageUid)
        const row = stmt.get(environment, userId, uid, side, messageUid) as TeamMessageReceiptRow | undefined
        if (row) items.push(toTeamMessageEntry(row))
      }
    } else {
      const rows = this.db.prepare(
        `SELECT message_uid, seq, team_read, visitor_read, read_count, unread_count, total_count, updated_at_millis
         FROM team_read_receipt_messages
         WHERE environment = ? AND user_id = ? AND conversation_uid = ? AND side = ?
         ORDER BY seq DESC, updated_at_millis DESC
         LIMIT 200`,
      ).all(environment, userId, uid, side) as unknown as TeamMessageReceiptRow[]
      for (const row of rows) items.push(toTeamMessageEntry(row))
    }

    return { ...(meta ? { meta } : {}), items }
  }

  /** Write-through Team Channel receipt summaries & conversation watermarks (zero member roster PII). */
  writeTeamReceipts(
    environment: string,
    userId: number,
    conversationUid: string,
    side: TeamSide,
    input: {
      readonly teamSeenSeq?: number
      readonly visitorReadSeq?: number
      readonly lastSeq?: number
      readonly myReadSeq?: number
      readonly unread?: number
      readonly revision?: number
      /** Monotonic ticket reserved before the network read started; fences stale writes after deny/revocation. */
      readonly ticket?: number
      readonly items?: ReadonlyArray<{
        readonly messageUid: string
        readonly sequence?: number
        readonly teamRead?: boolean
        readonly visitorRead?: boolean
        /** Only true when caller verified this message was authored on external side and confirmed read by team. */
        readonly advancesTeamSeen?: boolean
        /** Only true when caller verified this message was authored on team side and confirmed read by visitor. */
        readonly advancesVisitorRead?: boolean
        readonly summary?: TeamReceiptCounts
        readonly recalled?: boolean
      }>
    },
    now = Date.now(),
  ): boolean {
    const uid = conversationUid.trim()
    if (!environment || !validPositiveInt(userId) || uid === '') return false
    let written = false
    this.transaction(() => {
      const existing = this.db.prepare(
        `SELECT team_seen_seq, visitor_read_seq, last_seq, my_read_seq, unread, revision, fence_ticket, denied
         FROM team_read_receipt_meta
         WHERE environment = ? AND user_id = ? AND conversation_uid = ? AND side = ?`,
      ).get(environment, userId, uid, side) as {
        team_seen_seq: number
        visitor_read_seq: number
        last_seq: number
        my_read_seq: number
        unread: number
        revision: number
        fence_ticket: number
        denied: number
      } | undefined

      const existingFence = existing ? Math.max(0, Number(existing.fence_ticket)) : 0
      const isDenied = existing?.denied === 1
      const incomingTicket = validPositiveInt(input.ticket) ? input.ticket : 0
      // Fail-closed fence: any in-flight request started before a deny (ticket <= fence_ticket, or unticketed while denied)
      // must NEVER clear denied=1 or repopulate revoked receipt data.
      if (isDenied && (incomingTicket <= 0 || incomingTicket <= existingFence)) {
        return
      }
      if (incomingTicket > 0 && existingFence > incomingTicket) {
        return
      }

      const incomingRev = validNonNegInt(input.revision) ? input.revision : 0
      const existingRev = existing ? Math.max(0, Number(existing.revision)) : 0
      // Fence strictly older revision responses from overwriting newer conversation-level read state.
      if (existing && !isDenied && incomingRev > 0 && existingRev > 0 && incomingRev < existingRev) {
        return
      }

      const baseSeen = isDenied ? 0 : (existing ? Number(existing.team_seen_seq) : 0)
      const baseVisitor = isDenied ? 0 : (existing ? Number(existing.visitor_read_seq) : 0)
      let teamSeenSeq = Math.max(baseSeen, validNonNegInt(input.teamSeenSeq) ? input.teamSeenSeq : 0)
      let visitorReadSeq = Math.max(baseVisitor, validNonNegInt(input.visitorReadSeq) ? input.visitorReadSeq : 0)
      const lastSeq = validNonNegInt(input.lastSeq) ? input.lastSeq : (isDenied ? 0 : (existing ? Number(existing.last_seq) : 0))
      const myReadSeq = validNonNegInt(input.myReadSeq) ? input.myReadSeq : (isDenied ? 0 : (existing ? Number(existing.my_read_seq) : 0))
      const unread = validNonNegInt(input.unread) ? input.unread : (isDenied ? 0 : (existing ? Number(existing.unread) : 0))
      const nextRev = isDenied ? incomingRev : Math.max(existingRev, incomingRev)
      const nextFence = Math.max(existingFence, incomingTicket)

      if (input.items && input.items.length > 0) {
        const upsertMsg = this.db.prepare(
          `INSERT INTO team_read_receipt_messages (
             environment, user_id, conversation_uid, side, message_uid, seq,
             team_read, visitor_read, read_count, unread_count, total_count, updated_at_millis
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (environment, user_id, conversation_uid, side, message_uid)
           DO UPDATE SET
             seq = CASE WHEN excluded.seq > 0 THEN excluded.seq ELSE team_read_receipt_messages.seq END,
             team_read = COALESCE(excluded.team_read, team_read_receipt_messages.team_read),
             visitor_read = COALESCE(excluded.visitor_read, team_read_receipt_messages.visitor_read),
             read_count = COALESCE(excluded.read_count, team_read_receipt_messages.read_count),
             unread_count = COALESCE(excluded.unread_count, team_read_receipt_messages.unread_count),
             total_count = COALESCE(excluded.total_count, team_read_receipt_messages.total_count),
             updated_at_millis = excluded.updated_at_millis`,
        )
        const deleteMsg = this.db.prepare(
          `DELETE FROM team_read_receipt_messages
           WHERE environment = ? AND user_id = ? AND conversation_uid = ? AND side = ? AND message_uid = ?`,
        )
        for (const item of input.items) {
          const messageUid = item.messageUid.trim()
          if (messageUid === '') continue
          if (item.recalled) {
            deleteMsg.run(environment, userId, uid, side, messageUid)
            continue
          }
          const seq = validPositiveInt(item.sequence) ? item.sequence : 0
          if (item.advancesTeamSeen === true && item.teamRead === true && seq > teamSeenSeq) teamSeenSeq = seq
          if (item.advancesVisitorRead === true && item.visitorRead === true && seq > visitorReadSeq) visitorReadSeq = seq
          const validSummary = item.summary
            && validNonNegInt(item.summary.read)
            && validNonNegInt(item.summary.unread)
            && validNonNegInt(item.summary.total)
            && item.summary.read + item.summary.unread === item.summary.total
            ? item.summary
            : undefined
          upsertMsg.run(
            environment,
            userId,
            uid,
            side,
            messageUid,
            seq,
            typeof item.teamRead === 'boolean' ? (item.teamRead ? 1 : 0) : null,
            typeof item.visitorRead === 'boolean' ? (item.visitorRead ? 1 : 0) : null,
            validSummary ? validSummary.read : null,
            validSummary ? validSummary.unread : null,
            validSummary ? validSummary.total : null,
            now,
          )
        }
      }

      this.db.prepare(
        `INSERT INTO team_read_receipt_meta (
           environment, user_id, conversation_uid, side,
           team_seen_seq, visitor_read_seq, last_seq, my_read_seq, unread, revision, fence_ticket, denied, updated_at_millis
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
         ON CONFLICT (environment, user_id, conversation_uid, side)
         DO UPDATE SET
           team_seen_seq = CASE WHEN team_read_receipt_meta.denied = 1 THEN excluded.team_seen_seq ELSE MAX(team_read_receipt_meta.team_seen_seq, excluded.team_seen_seq) END,
           visitor_read_seq = CASE WHEN team_read_receipt_meta.denied = 1 THEN excluded.visitor_read_seq ELSE MAX(team_read_receipt_meta.visitor_read_seq, excluded.visitor_read_seq) END,
           last_seq = excluded.last_seq,
           my_read_seq = excluded.my_read_seq,
           unread = excluded.unread,
           revision = CASE WHEN team_read_receipt_meta.denied = 1 THEN excluded.revision ELSE MAX(team_read_receipt_meta.revision, excluded.revision) END,
           fence_ticket = MAX(team_read_receipt_meta.fence_ticket, excluded.fence_ticket),
           denied = 0,
           updated_at_millis = excluded.updated_at_millis`,
      ).run(environment, userId, uid, side, teamSeenSeq, visitorReadSeq, lastSeq, myReadSeq, unread, nextRev, nextFence, now)

      this.evictTeamMeta(environment, userId)
      this.evictTeamMessages(environment, userId)
      written = true
    })
    return written
  }

  /** Fail-closed: wipe all cached read receipts for an account (logout / account switch). */
  clearUser(environment: string, userId: number): void {
    if (!environment || !validPositiveInt(userId)) return
    this.transaction(() => {
      this.db.prepare('DELETE FROM chat_read_watermarks WHERE environment = ? AND user_id = ?').run(environment, userId)
      this.db.prepare('DELETE FROM chat_read_receipt_snapshots WHERE environment = ? AND user_id = ?').run(environment, userId)
      this.db.prepare('DELETE FROM team_read_receipt_meta WHERE environment = ? AND user_id = ?').run(environment, userId)
      this.db.prepare('DELETE FROM team_read_receipt_messages WHERE environment = ? AND user_id = ?').run(environment, userId)
    })
  }

  /** Fail-closed: wipe all cached receipts for a chat session across all scopes (revocation / privacy lock). */
  purgeChatSession(environment: string, userId: number, chatSessionUid: string): void {
    const uid = chatSessionUid.trim()
    if (!environment || !validPositiveInt(userId) || uid === '') return
    this.transaction(() => {
      this.db.prepare('DELETE FROM chat_read_watermarks WHERE environment = ? AND user_id = ? AND chat_session_uid = ?')
        .run(environment, userId, uid)
      this.db.prepare('DELETE FROM chat_read_receipt_snapshots WHERE environment = ? AND user_id = ? AND chat_session_uid = ?')
        .run(environment, userId, uid)
    })
  }

  /** Wipe cached per-message summary snapshots for a chat session while preserving monotonic DM peer watermark. */
  purgeChatSnapshots(environment: string, userId: number, chatSessionUid: string): void {
    const uid = chatSessionUid.trim()
    if (!environment || !validPositiveInt(userId) || uid === '') return
    this.transaction(() => {
      this.db.prepare('DELETE FROM chat_read_receipt_snapshots WHERE environment = ? AND user_id = ? AND chat_session_uid = ?')
        .run(environment, userId, uid)
    })
  }

  /** Fail-closed: wipe cached snapshots for one scope (e.g. revoked team_delegation scope). */
  purgeChatScope(environment: string, userId: number, scopeKey: string): void {
    const key = scopeKey.trim()
    if (!environment || !validPositiveInt(userId) || key === '') return
    this.transaction(() => {
      this.db.prepare('DELETE FROM chat_read_receipt_snapshots WHERE environment = ? AND user_id = ? AND scope_key = ?')
        .run(environment, userId, key)
    })
  }

  /** Wipe cached snapshot for a recalled/deleted chat message. */
  purgeChatItem(environment: string, userId: number, chatSessionUid: string, recordUid: string): void {
    const uid = chatSessionUid.trim()
    const itemUid = recordUid.trim()
    if (!environment || !validPositiveInt(userId) || uid === '' || itemUid === '') return
    this.transaction(() => {
      this.db.prepare(
        'DELETE FROM chat_read_receipt_snapshots WHERE environment = ? AND user_id = ? AND chat_session_uid = ? AND record_uid = ?',
      ).run(environment, userId, uid, itemUid)
    })
  }

  /** Fail-closed: mark Team conversation denied with a monotonic fence ticket and erase cached summaries. */
  denyTeamConversation(environment: string, userId: number, conversationUid?: string, side?: TeamSide, now = Date.now()): void {
    if (!environment || !validPositiveInt(userId)) return
    const uid = conversationUid?.trim() ?? ''
    this.transaction(() => {
      const fenceTicket = this.nextTeamTicket()
      if (uid === '') {
        this.db.prepare('DELETE FROM team_read_receipt_messages WHERE environment = ? AND user_id = ?').run(environment, userId)
        this.db.prepare(
          `UPDATE team_read_receipt_meta
           SET team_seen_seq = 0, visitor_read_seq = 0, last_seq = 0, my_read_seq = 0, unread = 0,
               fence_ticket = MAX(fence_ticket, ?), denied = 1, updated_at_millis = ?
           WHERE environment = ? AND user_id = ?`,
        ).run(fenceTicket, now, environment, userId)
        return
      }
      const sides: TeamSide[] = side ? [side] : ['team', 'external']
      for (const targetSide of sides) {
        this.db.prepare(
          'DELETE FROM team_read_receipt_messages WHERE environment = ? AND user_id = ? AND conversation_uid = ? AND side = ?',
        ).run(environment, userId, uid, targetSide)
        this.db.prepare(
          `INSERT INTO team_read_receipt_meta (
             environment, user_id, conversation_uid, side,
             team_seen_seq, visitor_read_seq, last_seq, my_read_seq, unread, revision, fence_ticket, denied, updated_at_millis
           ) VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, ?, 1, ?)
           ON CONFLICT (environment, user_id, conversation_uid, side)
           DO UPDATE SET
             team_seen_seq = 0, visitor_read_seq = 0, last_seq = 0, my_read_seq = 0, unread = 0,
             fence_ticket = MAX(team_read_receipt_meta.fence_ticket, excluded.fence_ticket),
             denied = 1, updated_at_millis = excluded.updated_at_millis`,
        ).run(environment, userId, uid, targetSide, fenceTicket, now)
      }
    })
  }

  /** Wipe cached snapshot for a recalled/deleted Team message (or entire conversation if messageUid omitted). */
  purgeTeamMessages(environment: string, userId: number, conversationUid: string, messageUid?: string, side?: TeamSide): void {
    const uid = conversationUid.trim()
    if (!environment || !validPositiveInt(userId) || uid === '') return
    const msg = messageUid?.trim() ?? ''
    this.transaction(() => {
      if (msg !== '' && side) {
        this.db.prepare(
          'DELETE FROM team_read_receipt_messages WHERE environment = ? AND user_id = ? AND conversation_uid = ? AND side = ? AND message_uid = ?',
        ).run(environment, userId, uid, side, msg)
      } else if (msg !== '') {
        this.db.prepare(
          'DELETE FROM team_read_receipt_messages WHERE environment = ? AND user_id = ? AND conversation_uid = ? AND message_uid = ?',
        ).run(environment, userId, uid, msg)
      } else if (side) {
        this.db.prepare(
          'DELETE FROM team_read_receipt_messages WHERE environment = ? AND user_id = ? AND conversation_uid = ? AND side = ?',
        ).run(environment, userId, uid, side)
      } else {
        this.db.prepare(
          'DELETE FROM team_read_receipt_messages WHERE environment = ? AND user_id = ? AND conversation_uid = ?',
        ).run(environment, userId, uid)
      }
    })
  }

  private evictDirectWatermarks(environment: string, userId: number): void {
    const countRow = this.db.prepare(
      'SELECT COUNT(*) AS cnt FROM chat_read_watermarks WHERE environment = ? AND user_id = ?',
    ).get(environment, userId) as { cnt: number } | undefined
    const overflow = Number(countRow?.cnt ?? 0) - MAX_DM_WATERMARKS_PER_ACCOUNT
    if (overflow <= 0) return
    this.db.prepare(
      `DELETE FROM chat_read_watermarks
       WHERE rowid IN (
         SELECT rowid FROM chat_read_watermarks
         WHERE environment = ? AND user_id = ?
         ORDER BY updated_at_millis ASC
         LIMIT ?
       )`,
    ).run(environment, userId, overflow)
  }

  private evictChatSnapshots(environment: string, userId: number): void {
    const countRow = this.db.prepare(
      'SELECT COUNT(*) AS cnt FROM chat_read_receipt_snapshots WHERE environment = ? AND user_id = ?',
    ).get(environment, userId) as { cnt: number } | undefined
    const overflow = Number(countRow?.cnt ?? 0) - MAX_CHAT_SNAPSHOTS_PER_ACCOUNT
    if (overflow <= 0) return
    this.db.prepare(
      `DELETE FROM chat_read_receipt_snapshots
       WHERE rowid IN (
         SELECT rowid FROM chat_read_receipt_snapshots
         WHERE environment = ? AND user_id = ?
         ORDER BY updated_at_millis ASC
         LIMIT ?
       )`,
    ).run(environment, userId, overflow)
  }

  private evictTeamMeta(environment: string, userId: number): void {
    const countRow = this.db.prepare(
      'SELECT COUNT(*) AS cnt FROM team_read_receipt_meta WHERE environment = ? AND user_id = ?',
    ).get(environment, userId) as { cnt: number } | undefined
    const overflow = Number(countRow?.cnt ?? 0) - MAX_TEAM_META_PER_ACCOUNT
    if (overflow <= 0) return
    this.db.prepare(
      `DELETE FROM team_read_receipt_meta
       WHERE rowid IN (
         SELECT rowid FROM team_read_receipt_meta
         WHERE environment = ? AND user_id = ?
         ORDER BY updated_at_millis ASC
         LIMIT ?
       )`,
    ).run(environment, userId, overflow)
  }

  private evictTeamMessages(environment: string, userId: number): void {
    const countRow = this.db.prepare(
      'SELECT COUNT(*) AS cnt FROM team_read_receipt_messages WHERE environment = ? AND user_id = ?',
    ).get(environment, userId) as { cnt: number } | undefined
    const overflow = Number(countRow?.cnt ?? 0) - MAX_TEAM_MESSAGES_PER_ACCOUNT
    if (overflow <= 0) return
    this.db.prepare(
      `DELETE FROM team_read_receipt_messages
       WHERE rowid IN (
         SELECT rowid FROM team_read_receipt_messages
         WHERE environment = ? AND user_id = ?
         ORDER BY updated_at_millis ASC
         LIMIT ?
       )`,
    ).run(environment, userId, overflow)
  }
}

interface TeamMessageReceiptRow {
  message_uid: string
  seq: number
  team_read: number | null
  visitor_read: number | null
  read_count: number | null
  unread_count: number | null
  total_count: number | null
  updated_at_millis: number
}

function toTeamMessageEntry(row: TeamMessageReceiptRow): LocalTeamReceiptMessageEntry {
  const hasSummary = row.read_count !== null && row.unread_count !== null && row.total_count !== null
    && validNonNegInt(Number(row.read_count))
    && validNonNegInt(Number(row.unread_count))
    && validNonNegInt(Number(row.total_count))
    && Number(row.read_count) + Number(row.unread_count) === Number(row.total_count)
  return {
    messageUid: row.message_uid,
    sequence: Math.max(0, Number(row.seq)),
    ...(row.team_read === null ? {} : { teamRead: Number(row.team_read) === 1 }),
    ...(row.visitor_read === null ? {} : { visitorRead: Number(row.visitor_read) === 1 }),
    ...(hasSummary ? {
      summary: {
        read: Number(row.read_count),
        unread: Number(row.unread_count),
        total: Number(row.total_count),
      },
    } : {}),
    updatedAtMillis: Math.max(0, Number(row.updated_at_millis)),
  }
}
