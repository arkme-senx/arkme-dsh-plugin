import type { DatabaseSync, StatementSync } from 'node:sqlite'
import type {
  ArkmeMessageSyncProgress,
  ChatSyncCommand,
  ChatSyncDirectoryAccess,
  ChatSyncDisplayEdge,
  ChatSyncLocalPage,
  ChatSyncPlan,
  ChatSyncProjection,
  ChatSyncSession,
  ChatSyncSessionDualTrackCursor,
  ChatSyncUnreadPreview,
  ChatSyncWork,
} from './chat-message-sync.js'
import type { ArkmeUnifiedTimelineEvent } from './unified-chat-timeline.js'

const MAX_WORK = 100_000
const MAX_SESSIONS = 10_000
type Row = Record<string, unknown>

// SQLite cannot seek a row-value inequality on multiple expression-index
// columns. Use one sortable key so large same-millisecond batches also seek.
// '/' sorts before every hex digit, so prefix-related relation IDs stay ordered.
const displayKey = (millis: string, tie: string, id: string) => `(printf('%016x',${millis})||hex(${tie})||'/'||${id})`
const bodyDisplayKey = (prefix: string) => displayKey(`json_extract(${prefix}payload,'$.occurredAtMillis')`, `json_extract(${prefix}payload,'$.orderTie')`, `${prefix}event_id`)


const byteLen = (value: string): number => Buffer.byteLength(value, 'utf8')

export const LEGACY_MESSAGE_SYNC_TRIGGERS = [
  'sync_account_added',
  'sync_account_changed',
  'sync_ack_added',
  'sync_work_added',
  'sync_work_removed',
  'sync_session_added',
  'sync_session_changed',
  'sync_session_pts_added',
  'sync_session_pts_removed',
  'sync_budget_account_added',
  'sync_budget_account_changed',
  'sync_budget_ack_added',
  'sync_budget_session_added',
  'sync_budget_session_changed',
  'sync_budget_session_pts_added',
  'sync_budget_session_pts_removed',
  'sync_budget_work_added',
  'sync_budget_work_removed',
  'sync_budget_body_added',
  'sync_budget_body_changed',
  'sync_budget_body_removed',
] as const

/** Single transactional write/accounting gateway for timeline + message-sync tables. */
export class TimelineStorageAccounting {
  private readonly statements = new Map<string, StatementSync>()
  constructor(private readonly db: DatabaseSync) {}
  private prepare(sql: string): StatementSync {
    let statement = this.statements.get(sql)
    if (!statement) { statement = this.db.prepare(sql); this.statements.set(sql, statement) }
    return statement
  }
  clearStatements(): void { this.statements.clear() }
  addCacheBytes(delta: number): void {
    if (delta !== 0) this.prepare('UPDATE cache_stats SET bytes=bytes+? WHERE id=1').run(delta)
  }
  addSyncMetadataBytes(delta: number): void {
    if (delta === 0) return
    this.prepare('UPDATE message_sync_stats SET metadata=metadata+? WHERE id=1').run(delta)
    this.prepare('UPDATE cache_stats SET bytes=bytes+? WHERE id=1').run(delta)
  }
  addSyncBodyBytes(delta: number): void {
    if (delta !== 0) this.prepare('UPDATE message_sync_stats SET bodies=bodies+? WHERE id=1').run(delta)
  }
  recalibrateStats(): void {
    this.db.exec(`
      UPDATE contents SET refs=(SELECT COUNT(*) FROM entries e WHERE e.scope=contents.scope AND e.event_id=contents.event_id);
      INSERT OR REPLACE INTO message_sync_stats(id,metadata,bodies) VALUES (
        1,
        COALESCE((SELECT SUM(length(CAST(checkpoint AS BLOB))+128) FROM message_sync_accounts),0)+
        COALESCE((SELECT SUM(length(CAST(scope||id||event_id||item_key AS BLOB))+192) FROM message_sync_work),0)+
        COALESCE((SELECT SUM(length(CAST(scope||source_key||position AS BLOB))+128) FROM message_sync_sessions),0)+
        COALESCE((SELECT SUM(length(CAST(account||uid||source_key AS BLOB))+96) FROM message_sync_session_pts),0)+
        COALESCE((SELECT SUM(length(CAST(account||source_key AS BLOB))+64) FROM message_sync_acks),0),
        COALESCE((SELECT SUM(length(CAST(payload AS BLOB))) FROM contents c WHERE EXISTS(SELECT 1 FROM message_sync_work w WHERE w.scope=c.scope AND w.event_id=c.event_id)),0)
      );
      INSERT OR REPLACE INTO cache_stats(id,bytes) VALUES (
        1,
        COALESCE((SELECT SUM(length(CAST(payload AS BLOB))) FROM contents),0)+
        COALESCE((SELECT SUM(length(CAST(metadata AS BLOB))) FROM pages),0)+
        COALESCE((SELECT metadata FROM message_sync_stats WHERE id=1),0)
      );
    `)
  }
  private hasWork(scope: string, eventId: string): boolean {
    return this.prepare('SELECT 1 FROM message_sync_work WHERE scope=? AND event_id=? LIMIT 1').get(scope, eventId) !== undefined
  }
  private workCount(scope: string, eventId: string): number {
    return Number(this.prepare('SELECT COUNT(*) AS n FROM message_sync_work WHERE scope=? AND event_id=?').get(scope, eventId)!.n)
  }
  private contentBytes(scope: string, eventId: string): number {
    return Number(this.prepare('SELECT COALESCE(length(CAST(payload AS BLOB)),0) AS bytes FROM contents WHERE scope=? AND event_id=?').get(scope, eventId)?.bytes ?? 0)
  }
  private accountBytes(checkpoint: string): number { return byteLen(checkpoint) + 128 }
  private ackBytes(account: string, sourceKey: string): number { return byteLen(account + sourceKey) + 64 }
  private sessionBytes(scope: string, sourceKey: string, position: string): number { return byteLen(scope + sourceKey + position) + 128 }
  private sessionPtsBytes(account: string, uid: string, sourceKey: string): number { return byteLen(account + uid + sourceKey) + 96 }
  private workBytes(scope: string, id: string, eventId: string, itemKey: string): number { return byteLen(scope + id + eventId + itemKey) + 192 }

  insertPage(scope: string, request: string, metadata: string, touched: number, ticket: number, latest: number): void {
    this.prepare('INSERT INTO pages VALUES (?,?,?,?,?,?)').run(scope, request, metadata, touched, ticket, latest)
    this.addCacheBytes(byteLen(metadata))
  }
  deletePage(scope: string, request: string): void {
    const deleted = this.prepare('DELETE FROM pages WHERE scope=? AND request=? RETURNING length(CAST(metadata AS BLOB)) AS bytes').get(scope, request)
    this.prepare('DELETE FROM page_generations WHERE scope=? AND request=?').run(scope, request)
    if (deleted) this.addCacheBytes(-Number(deleted.bytes))
  }
  deletePagesByScope(scope: string): void {
    const rows = this.prepare('DELETE FROM pages WHERE scope=? RETURNING length(CAST(metadata AS BLOB)) AS bytes').all(scope)
    this.prepare('DELETE FROM page_generations WHERE scope=?').run(scope)
    let bytes = 0
    for (const row of rows) bytes += Number(row.bytes)
    this.addCacheBytes(-bytes)
  }
  deleteAllPages(): void {
    const rows = this.prepare('DELETE FROM pages RETURNING length(CAST(metadata AS BLOB)) AS bytes').all()
    this.db.exec('DELETE FROM page_generations')
    let bytes = 0
    for (const row of rows) bytes += Number(row.bytes)
    this.addCacheBytes(-bytes)
  }
  insertEntry(scope: string, request: string, ordinal: number, eventId: string, token: string): void {
    this.prepare('INSERT INTO entries VALUES (?,?,?,?,?)').run(scope, request, ordinal, eventId, token)
    this.prepare('UPDATE contents SET refs=refs+1 WHERE scope=? AND event_id=?').run(scope, eventId)
  }
  private decrementRefs(rows: Row[]): number {
    if (!rows.length) return 0
    const counts = new Map<string, { scope: string; eventId: string; count: number }>()
    for (const row of rows) {
      const scope = String(row.scope), eventId = String(row.event_id), key = `${scope}\0${eventId}`
      const existing = counts.get(key)
      if (existing) existing.count++
      else counts.set(key, { scope, eventId, count: 1 })
    }
    const update = this.prepare('UPDATE contents SET refs=refs-? WHERE scope=? AND event_id=?')
    for (const entry of counts.values()) update.run(entry.count, entry.scope, entry.eventId)
    return rows.length
  }
  deleteEntriesByRequest(scope: string, request: string): number {
    return this.decrementRefs(this.prepare('DELETE FROM entries WHERE scope=? AND request=? RETURNING scope,event_id').all(scope, request))
  }
  deleteEntriesByScope(scope: string): number {
    return this.decrementRefs(this.prepare('DELETE FROM entries WHERE scope=? RETURNING scope,event_id').all(scope))
  }
  deleteEntriesByEvent(scope: string, eventId: string): number {
    return this.decrementRefs(this.prepare('DELETE FROM entries WHERE scope=? AND event_id=? RETURNING scope,event_id').all(scope, eventId))
  }
  deleteEntriesForRetiredSource(scope: string, source: string, ticket: number): number {
    return this.decrementRefs(this.prepare('DELETE FROM entries WHERE scope=? AND event_id IN (SELECT event_id FROM contents WHERE scope=? AND source=? AND ticket<=?) RETURNING scope,event_id').all(scope, scope, source, ticket))
  }
  deleteAllEntries(): void {
    this.db.exec('DELETE FROM entries')
  }
  private applyContentDelta(scope: string, eventId: string, delta: number, batch?: { cache: number; syncBody: number }): void {
    if (delta === 0) return
    if (batch) {
      batch.cache += delta
      if (this.hasWork(scope, eventId)) batch.syncBody += delta
      return
    }
    this.addCacheBytes(delta)
    if (this.hasWork(scope, eventId)) this.addSyncBodyBytes(delta)
  }
  flushContentBatch(batch: { cache: number; syncBody: number }): void {
    this.addCacheBytes(batch.cache)
    this.addSyncBodyBytes(batch.syncBody)
    batch.cache = 0
    batch.syncBody = 0
  }
  upsertContent(scope: string, eventId: string, source: string, payload: string, version: number, ticket: number, guarded: boolean, batch?: { cache: number; syncBody: number }): void {
    const previous = this.prepare('SELECT length(CAST(payload AS BLOB)) AS bytes FROM contents WHERE scope=? AND event_id=?').get(scope, eventId)
    const result = guarded
      ? this.prepare(`INSERT INTO contents(scope,event_id,source,payload,version,ticket) VALUES (?,?,?,?,?,?) ON CONFLICT(scope,event_id) DO UPDATE SET payload=excluded.payload,version=excluded.version,ticket=max(contents.ticket,excluded.ticket)
        WHERE (excluded.ticket>=contents.ticket OR json_extract(contents.payload,'$.contentStatus')<>'unavailable')
          AND (excluded.version>contents.version OR excluded.ticket>=contents.ticket AND (excluded.version>=contents.version OR excluded.version=0 AND json_extract(excluded.payload,'$.contentStatus')='unavailable'))`).run(scope, eventId, source, payload, version, ticket)
      : this.prepare(`INSERT INTO contents(scope,event_id,source,payload,version,ticket) VALUES (?,?,?,?,?,?) ON CONFLICT(scope,event_id) DO UPDATE SET
        payload=excluded.payload,version=excluded.version,ticket=excluded.ticket`).run(scope, eventId, source, payload, version, ticket)
    if (Number(result.changes) === 0) return
    const delta = previous === undefined
      ? byteLen(payload)
      : byteLen(payload) - Number(previous.bytes)
    this.applyContentDelta(scope, eventId, delta, batch)
  }
  updateContentPayload(scope: string, eventId: string, payload: string, ticket: number): void {
    const previous = this.prepare('SELECT length(CAST(payload AS BLOB)) AS bytes FROM contents WHERE scope=? AND event_id=?').get(scope, eventId)
    if (!previous) return
    this.prepare('UPDATE contents SET payload=?,ticket=? WHERE scope=? AND event_id=?').run(payload, ticket, scope, eventId)
    this.applyContentDelta(scope, eventId, byteLen(payload) - Number(previous.bytes))
  }
  private recordDeletedContents(rows: Row[]): void {
    if (!rows.length) return
    let cacheBytes = 0, bodyBytes = 0
    for (const row of rows) {
      const bytes = Number(row.bytes)
      cacheBytes += bytes
      if (this.hasWork(String(row.scope), String(row.event_id))) bodyBytes += bytes
    }
    this.addCacheBytes(-cacheBytes)
    this.addSyncBodyBytes(-bodyBytes)
  }
  deleteContentsByScope(scope: string): void {
    this.recordDeletedContents(this.prepare('DELETE FROM contents WHERE scope=? RETURNING scope,event_id,length(CAST(payload AS BLOB)) AS bytes').all(scope))
  }
  deleteContentsByEvent(scope: string, eventId: string): void {
    this.recordDeletedContents(this.prepare('DELETE FROM contents WHERE scope=? AND event_id=? RETURNING scope,event_id,length(CAST(payload AS BLOB)) AS bytes').all(scope, eventId))
  }
  deleteContentsByScopeSource(scope: string, source: string, eventId?: string): void {
    const rows = eventId === undefined
      ? this.prepare('DELETE FROM contents WHERE scope=? AND source=? RETURNING scope,event_id,length(CAST(payload AS BLOB)) AS bytes').all(scope, source)
      : this.prepare('DELETE FROM contents WHERE scope=? AND source=? AND event_id=? RETURNING scope,event_id,length(CAST(payload AS BLOB)) AS bytes').all(scope, source, eventId)
    this.recordDeletedContents(rows)
  }
  deleteContentsWhere(sqlCondition: string, ...params: (string | number | bigint | Uint8Array | null)[]): void {
    this.recordDeletedContents(this.prepare(`DELETE FROM contents WHERE ${sqlCondition} RETURNING scope,event_id,length(CAST(payload AS BLOB)) AS bytes`).all(...params))
  }
  deleteOrphanContents(scope?: string): void {
    const rows = scope === undefined
      ? this.prepare('DELETE FROM contents WHERE refs=0 AND NOT EXISTS (SELECT 1 FROM message_sync_work w WHERE w.scope=contents.scope AND w.event_id=contents.event_id) RETURNING length(CAST(payload AS BLOB)) AS bytes').all()
      : this.prepare('DELETE FROM contents WHERE scope=? AND refs=0 AND NOT EXISTS (SELECT 1 FROM message_sync_work w WHERE w.scope=contents.scope AND w.event_id=contents.event_id) RETURNING length(CAST(payload AS BLOB)) AS bytes').all(scope)
    let bytes = 0
    for (const row of rows) bytes += Number(row.bytes)
    this.addCacheBytes(-bytes)
  }
  deleteAllContents(): void {
    const rows = this.prepare('DELETE FROM contents RETURNING length(CAST(payload AS BLOB)) AS bytes').all()
    let bytes = 0
    for (const row of rows) bytes += Number(row.bytes)
    this.addCacheBytes(-bytes)
    this.prepare('UPDATE message_sync_stats SET bodies=0 WHERE id=1').run()
  }
  ensureAccount(account: string, epoch: number): void {
    const result = this.prepare('INSERT OR IGNORE INTO message_sync_accounts(account,epoch) VALUES (?,?)').run(account, epoch)
    if (Number(result.changes) > 0) this.addSyncMetadataBytes(this.accountBytes(''))
  }
  updateAccountCheckpoint(account: string, checkpoint: string, extraSetSql?: string, ...extraParams: (string | number | bigint | Uint8Array | null)[]): void {
    const old = this.prepare('SELECT checkpoint FROM message_sync_accounts WHERE account=?').get(account)
    if (!old) return
    const sql = extraSetSql ? `UPDATE message_sync_accounts SET checkpoint=?,${extraSetSql} WHERE account=?` : 'UPDATE message_sync_accounts SET checkpoint=? WHERE account=?'
    this.prepare(sql).run(checkpoint, ...extraParams, account)
    this.addSyncMetadataBytes(byteLen(checkpoint) - byteLen(String(old.checkpoint)))
  }
  deleteAccount(account: string): number {
    const row = this.prepare('DELETE FROM message_sync_accounts WHERE account=? RETURNING checkpoint').get(account)
    if (!row) return 0
    this.addSyncMetadataBytes(-this.accountBytes(String(row.checkpoint)))
    return 1
  }
  upsertAck(account: string, sourceKey: string, through: number, maxSessions: number): void {
    const existed = this.prepare('SELECT 1 FROM message_sync_acks WHERE account=? AND source_key=?').get(account, sourceKey) !== undefined
    const result = this.prepare(`INSERT INTO message_sync_acks(account,source_key,through)
      SELECT ?,?,? WHERE (SELECT COUNT(*) FROM message_sync_acks)<? OR EXISTS(SELECT 1 FROM message_sync_acks WHERE account=? AND source_key=?)
      ON CONFLICT(account,source_key) DO UPDATE SET through=max(through,excluded.through)`)
      .run(account, sourceKey, through, maxSessions, account, sourceKey)
    if (!existed && Number(result.changes) > 0) this.addSyncMetadataBytes(this.ackBytes(account, sourceKey))
  }
  deleteAck(account: string, sourceKey: string): number {
    const row = this.prepare('DELETE FROM message_sync_acks WHERE account=? AND source_key=? RETURNING account,source_key').get(account, sourceKey)
    if (!row) return 0
    this.addSyncMetadataBytes(-this.ackBytes(String(row.account), String(row.source_key)))
    return 1
  }
  insertSessionIfMissing(account: string, uid: string, scope: string, sourceKey: string, kind: number, membership: number, position: string, accessible: number): void {
    const result = this.prepare(`INSERT OR IGNORE INTO message_sync_sessions(account,uid,scope,source_key,kind,membership,position,accessible)
      VALUES (?,?,?,?,?,?,?,?)`).run(account, uid, scope, sourceKey, kind, membership, position, accessible)
    if (Number(result.changes) > 0) this.addSyncMetadataBytes(this.sessionBytes(scope, sourceKey, position))
  }
  upsertSession(account: string, uid: string, scope: string, sourceKey: string, kind: number, membership: number, position: string, accessible: number, updateMode: 'full' | 'restrict' | 'recover' | 'recheck_ok', resetMembership = false): void {
    const old = this.prepare('SELECT position FROM message_sync_sessions WHERE account=? AND uid=?').get(account, uid)
    if (updateMode === 'full') {
      this.prepare(`INSERT INTO message_sync_sessions VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(account,uid) DO UPDATE SET
        kind=excluded.kind,membership=excluded.membership,position=excluded.position,accessible=excluded.accessible`).run(account, uid, scope, sourceKey, kind, membership, position, accessible)
      if (!old) this.addSyncMetadataBytes(this.sessionBytes(scope, sourceKey, position))
      else this.addSyncMetadataBytes(byteLen(position) - byteLen(String(old.position)))
      return
    }
    if (updateMode === 'restrict') {
      this.prepare(`INSERT INTO message_sync_sessions(account,uid,scope,source_key,kind,membership,position,accessible)
        VALUES (?,?,?,?,?,-1,?,0)
        ON CONFLICT(account,uid) DO UPDATE SET kind=CASE WHEN excluded.kind>0 THEN excluded.kind ELSE kind END,accessible=0`)
        .run(account, uid, scope, sourceKey, kind, position)
    } else if (updateMode === 'recover') {
      this.prepare(`INSERT INTO message_sync_sessions(account,uid,scope,source_key,kind,membership,position,accessible)
        VALUES (?,?,?,?,?,-1,?,1)
        ON CONFLICT(account,uid) DO UPDATE SET
          kind=CASE WHEN excluded.kind>0 THEN excluded.kind ELSE kind END,
          membership=CASE WHEN ? THEN -1 ELSE membership END,
          accessible=1`)
        .run(account, uid, scope, sourceKey, kind, position, resetMembership ? 1 : 0)
    } else {
      this.prepare(`INSERT INTO message_sync_sessions(account,uid,scope,source_key,kind,membership,position,accessible)
        VALUES (?,?,?,?,0,-1,?,1)
        ON CONFLICT(account,uid) DO UPDATE SET membership=-1,accessible=1`)
        .run(account, uid, scope, sourceKey, position)
    }
    if (!old) this.addSyncMetadataBytes(this.sessionBytes(scope, sourceKey, position))
  }
  deleteSession(account: string, uid: string): number {
    const row = this.prepare('DELETE FROM message_sync_sessions WHERE account=? AND uid=? RETURNING scope,source_key,position').get(account, uid)
    if (!row) return 0
    this.addSyncMetadataBytes(-this.sessionBytes(String(row.scope), String(row.source_key), String(row.position)))
    return 1
  }
  upsertSessionPts(account: string, uid: string, scope: string, sourceKey: string, sessionPts: number, ready: number, membershipRevision: number, recheckPending: number, preserveCursor = false): void {
    const old = this.prepare('SELECT source_key FROM message_sync_session_pts WHERE account=? AND uid=?').get(account, uid)
    if (preserveCursor) {
      this.prepare(`INSERT INTO message_sync_session_pts(account,uid,scope,source_key,session_pts,session_pts_ready,membership_revision,membership_recheck_pending)
        VALUES (?,?,?,?,0,0,-1,0)
        ON CONFLICT(account,uid) DO UPDATE SET scope=excluded.scope,source_key=excluded.source_key,membership_recheck_pending=0`)
        .run(account, uid, scope, sourceKey)
    } else {
      this.prepare(`INSERT INTO message_sync_session_pts(account,uid,scope,source_key,session_pts,session_pts_ready,membership_revision,membership_recheck_pending)
        VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(account,uid) DO UPDATE SET
          scope=excluded.scope,source_key=excluded.source_key,session_pts=excluded.session_pts,session_pts_ready=excluded.session_pts_ready,
          membership_revision=excluded.membership_revision,membership_recheck_pending=excluded.membership_recheck_pending`)
        .run(account, uid, scope, sourceKey, sessionPts, ready, membershipRevision, recheckPending)
    }
    if (!old) this.addSyncMetadataBytes(this.sessionPtsBytes(account, uid, sourceKey))
    else if (String(old.source_key) !== sourceKey) this.addSyncMetadataBytes(byteLen(sourceKey) - byteLen(String(old.source_key)))
  }
  deleteSessionPts(account: string, uid: string): number {
    const row = this.prepare('DELETE FROM message_sync_session_pts WHERE account=? AND uid=? RETURNING source_key').get(account, uid)
    if (!row) return 0
    this.addSyncMetadataBytes(-this.sessionPtsBytes(account, uid, String(row.source_key)))
    return 1
  }
  recordWorkInserted(scope: string, id: string, eventId: string, itemKey: string): void {
    this.addSyncMetadataBytes(this.workBytes(scope, id, eventId, itemKey))
    if (this.workCount(scope, eventId) === 1) this.addSyncBodyBytes(this.contentBytes(scope, eventId))
  }
  private recordWorkRemoved(rows: Row[]): number {
    if (!rows.length) return 0
    let metaBytes = 0
    const pairs = new Map<string, { scope: string; eventId: string }>()
    for (const row of rows) {
      const scope = String(row.scope), id = String(row.id), eventId = String(row.event_id), itemKey = String(row.item_key)
      metaBytes += this.workBytes(scope, id, eventId, itemKey)
      pairs.set(`${scope}\0${eventId}`, { scope, eventId })
    }
    this.addSyncMetadataBytes(-metaBytes)
    let bodyBytes = 0
    for (const pair of pairs.values()) {
      if (this.workCount(pair.scope, pair.eventId) === 0) bodyBytes += this.contentBytes(pair.scope, pair.eventId)
    }
    this.addSyncBodyBytes(-bodyBytes)
    return rows.length
  }
  deleteReleasedWork(account: string): number {
    return this.recordWorkRemoved(this.prepare('DELETE FROM message_sync_work WHERE account=? AND pending=0 AND unread=0 RETURNING scope,id,event_id,item_key').all(account))
  }
  deleteWorkItem(account: string, uid: string, id: string): number {
    return this.recordWorkRemoved(this.prepare('DELETE FROM message_sync_work WHERE account=? AND uid=? AND id=? RETURNING scope,id,event_id,item_key').all(account, uid, id))
  }
}

/** Shares the timeline database and transaction boundary; runs only in its Worker. */
export class ChatMessageSyncStore {
  private grantsUntilPrune = 0
  private readonly statements = new Map<string, StatementSync>()
  private prepare(sql: string): StatementSync {
    let statement = this.statements.get(sql)
    if (!statement) { statement = this.db.prepare(sql); this.statements.set(sql, statement) }
    return statement
  }
  clearStatements(): void { this.statements.clear() }
  constructor(
    private readonly db: DatabaseSync,
    private readonly reserve: () => number,
    private readonly enforceBudget: () => void,
    private readonly accounting: TimelineStorageAccounting,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS message_sync_accounts (
      account TEXT PRIMARY KEY, epoch INTEGER NOT NULL, checkpoint TEXT NOT NULL DEFAULT '', cycle INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 0, discovering INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0, terminal INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0, dispatch_uid TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS message_sync_sessions (
      account TEXT NOT NULL, uid TEXT NOT NULL, scope TEXT NOT NULL UNIQUE, source_key TEXT NOT NULL, kind INTEGER NOT NULL,
      membership INTEGER NOT NULL, position TEXT NOT NULL, accessible INTEGER NOT NULL, PRIMARY KEY(account,uid));
      CREATE INDEX IF NOT EXISTS contents_message_display_key ON contents(scope,${bodyDisplayKey('')})
        WHERE source='messages' AND json_extract(payload,'$.contentStatus')='available';
      CREATE INDEX IF NOT EXISTS message_sync_source ON message_sync_sessions(source_key);
      CREATE TABLE IF NOT EXISTS message_sync_acks (account TEXT NOT NULL, source_key TEXT NOT NULL, through INTEGER NOT NULL, PRIMARY KEY(account,source_key));
      CREATE TABLE IF NOT EXISTS message_sync_work (
      account TEXT NOT NULL, uid TEXT NOT NULL, id TEXT NOT NULL, scope TEXT NOT NULL, event_id TEXT NOT NULL, item_key TEXT NOT NULL,
      revision INTEGER NOT NULL, version INTEGER NOT NULL, stored_revision INTEGER NOT NULL DEFAULT -1, stored_version INTEGER NOT NULL DEFAULT -1,
      state TEXT NOT NULL, sequence INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 1,
      cycle INTEGER NOT NULL, counted INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 1,
      attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(account,uid,id));
      CREATE INDEX IF NOT EXISTS message_sync_pending ON message_sync_work(account,retry_at,uid,sequence) WHERE pending=1;
      CREATE INDEX IF NOT EXISTS message_sync_fair ON message_sync_work(account,uid,retry_at,sequence) WHERE pending=1;
      CREATE INDEX IF NOT EXISTS message_sync_pin ON message_sync_work(scope,event_id);
      DROP INDEX IF EXISTS message_sync_local;
      CREATE INDEX IF NOT EXISTS message_sync_cached ON message_sync_work(scope,sequence DESC) WHERE stored_version>=0 AND state IN ('available','pending','missing');
      CREATE INDEX IF NOT EXISTS message_sync_item ON message_sync_work(scope,item_key);`)
    this.db.exec(`CREATE TABLE IF NOT EXISTS timeline_access_grants (scope TEXT PRIMARY KEY, ticket INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS timeline_grants_by_ticket ON timeline_access_grants(ticket DESC);
      CREATE TABLE IF NOT EXISTS timeline_denied_sources (scope TEXT PRIMARY KEY, account TEXT NOT NULL, source_key TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS timeline_denials_by_account ON timeline_denied_sources(account,source_key);
      CREATE TABLE IF NOT EXISTS message_sync_session_pts (
        account TEXT NOT NULL, uid TEXT NOT NULL, scope TEXT NOT NULL DEFAULT '', source_key TEXT NOT NULL,
        session_pts INTEGER NOT NULL DEFAULT 0, session_pts_ready INTEGER NOT NULL DEFAULT 0,
        membership_revision INTEGER NOT NULL DEFAULT -1, membership_recheck_pending INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(account,uid));
      CREATE INDEX IF NOT EXISTS message_sync_session_pts_recheck ON message_sync_session_pts(account,source_key) WHERE membership_recheck_pending=1;`)
    this.ensureDualTrackColumns()
    this.db.exec('CREATE INDEX IF NOT EXISTS message_sync_session_pts_scope ON message_sync_session_pts(scope) WHERE membership_recheck_pending=1;')
    this.initializeBudget()
  }
  private ensureDualTrackColumns(): void {
    const existing = new Set(
      this.db.prepare('PRAGMA table_info(message_sync_accounts)').all().map(row => String((row as Row).name)),
    )
    const additions: Array<[string, string]> = [
      ['account_pts', 'INTEGER NOT NULL DEFAULT 0'],
      ['account_pts_ready', 'INTEGER NOT NULL DEFAULT 0'],
      ['pending_account_pts_anchor', 'INTEGER NOT NULL DEFAULT -1'],
      ['post_anchor_diff_pending', 'INTEGER NOT NULL DEFAULT 0'],
      ['auth_revision', 'INTEGER NOT NULL DEFAULT 0'],
    ]
    for (const [column, definition] of additions) {
      if (!existing.has(column)) this.db.exec(`ALTER TABLE message_sync_accounts ADD COLUMN ${column} ${definition}`)
    }
    const ptsCols = new Set(
      this.db.prepare('PRAGMA table_info(message_sync_session_pts)').all().map(row => String((row as Row).name)),
    )
    if (!ptsCols.has('scope')) {
      this.db.exec("ALTER TABLE message_sync_session_pts ADD COLUMN scope TEXT NOT NULL DEFAULT ''")
    }
  }
  isRecheckPending(scope: string): boolean {
    if (!scope) return false
    return this.prepare('SELECT 1 FROM message_sync_session_pts WHERE scope=? AND membership_recheck_pending=1 LIMIT 1').get(scope) !== undefined
  }
  private initializeBudget(): void {
    // O(1) admission checks maintained explicitly in transactions (no SQLite triggers).
    this.db.exec('CREATE TABLE IF NOT EXISTS message_sync_stats (id INTEGER PRIMARY KEY, metadata INTEGER NOT NULL, bodies INTEGER NOT NULL)')
    if (!this.prepare('SELECT id FROM message_sync_stats WHERE id=1').get()) this.db.exec(`INSERT INTO message_sync_stats SELECT 1,
        COALESCE((SELECT SUM(length(CAST(checkpoint AS BLOB))+128) FROM message_sync_accounts),0)+
        COALESCE((SELECT SUM(length(CAST(scope||id||event_id||item_key AS BLOB))+192) FROM message_sync_work),0)+
        COALESCE((SELECT SUM(length(CAST(scope||source_key||position AS BLOB))+128) FROM message_sync_sessions),0)+
        COALESCE((SELECT SUM(length(CAST(account||uid||source_key AS BLOB))+96) FROM message_sync_session_pts),0)+
        COALESCE((SELECT SUM(length(CAST(account||source_key AS BLOB))+64) FROM message_sync_acks),0),
        COALESCE((SELECT SUM(length(CAST(payload AS BLOB))) FROM contents c WHERE EXISTS(SELECT 1 FROM message_sync_work w WHERE w.scope=c.scope AND w.event_id=c.event_id)),0);`)
  }
  private get(account: string): Row {
    const row = this.prepare('SELECT * FROM message_sync_accounts WHERE account=?').get(account)
    if (!row) throw new Error('message-sync-account-missing')
    return row
  }
  private assert(account: string, epoch: number): Row {
    const row = this.get(account)
    if (row.epoch !== epoch) throw new Error('message-sync-stale')
    return row
  }
  private status(account: string): ChatSyncPlan {
    const row = this.get(account)
    const remaining = this.prepare('SELECT COUNT(*) AS pending,MIN(retry_at) AS retry FROM message_sync_work WHERE account=? AND pending=1').get(account)!
    const progress: ArkmeMessageSyncProgress = { accountKey: account, cycle: Number(row.cycle), revision: Number(row.revision),
      phase: row.discovering ? 'discovering' : remaining.pending ? 'syncing' : 'idle', total: Number(row.total), completed: Number(row.completed),
      terminal: Number(row.terminal), pending: Number(remaining.pending), ...(Number(remaining.retry) > 0 ? { retryAtMillis: Number(remaining.retry) } : {}) }
    return {
      progress,
      epoch: Number(row.epoch),
      checkpoint: String(row.checkpoint),
      active: row.active === 1,
      dualTrack: {
        accountPts: Math.max(0, Number(row.account_pts ?? 0)),
        accountPtsReady: Number(row.account_pts_ready ?? 0) === 1,
        pendingAccountPtsAnchor: Number(row.pending_account_pts_anchor ?? -1),
        postAnchorDiffPending: Number(row.post_anchor_diff_pending ?? 0) === 1,
        authRevision: Math.max(0, Number(row.auth_revision ?? 0)),
      },
    }
  }
  command(command: ChatSyncCommand): unknown {
    if (command.action === 'read') return this.read(command.scope, command.limit, command.anchorId, command.before, command.excludeWindowRevision, command.displayBefore)
    const { account } = command
    if (command.action === 'status') return this.status(account)
    if (command.action === 'restricted-sources') {
      // Probe the account index once per cached directory candidate, even with years of old denials.
      return this.prepare(`SELECT k.value AS source_key FROM json_each(?) k WHERE EXISTS (
        SELECT 1 FROM timeline_denied_sources d WHERE d.account=? AND d.source_key=k.value)`)
        .all(JSON.stringify([...new Set(command.sourceKeys)]), account).map(row => String(row.source_key))
    }
    if (command.action === 'directory-access') {
      const encoded = JSON.stringify([...new Set(command.sourceKeys)])
      this.db.exec('BEGIN DEFERRED')
      try {
        const restricted = this.prepare(`SELECT k.value AS source_key FROM json_each(?) k WHERE EXISTS (
          SELECT 1 FROM timeline_denied_sources d WHERE d.account=? AND d.source_key=k.value)`)
          .all(encoded, account).map(row => String(row.source_key))
        const pendingRecheck = this.prepare(`SELECT k.value AS source_key FROM json_each(?) k WHERE EXISTS (
          SELECT 1 FROM message_sync_session_pts p WHERE p.account=? AND p.source_key=k.value AND p.membership_recheck_pending=1)`)
          .all(encoded, account).map(row => String(row.source_key))
        this.db.exec('COMMIT')
        return { restricted, pendingRecheck } satisfies ChatSyncDirectoryAccess
      } catch (error) { this.db.exec('ROLLBACK'); throw error }
    }
    if (command.action === 'resolve-uids') {
      if (!command.sourceKeys.length) return []
      return this.prepare(`SELECT DISTINCT s.uid FROM json_each(?) k
        JOIN message_sync_sessions s ON s.account=? AND s.source_key=k.value
        WHERE s.accessible=1 LIMIT 64`)
        .all(JSON.stringify([...new Set(command.sourceKeys.slice(0, 64))]), account)
        .map(row => String(row.uid))
    }
    if (command.action === 'session-cursor') {
      this.db.exec('BEGIN DEFERRED')
      try {
        const acct = this.prepare('SELECT auth_revision FROM message_sync_accounts WHERE account=?').get(account)
        const authRevision = Math.max(0, Number(acct?.auth_revision ?? 0))
        const ptsRow = this.prepare(`SELECT p.session_pts,p.session_pts_ready,p.membership_revision,p.membership_recheck_pending,s.accessible
          FROM message_sync_session_pts p
          LEFT JOIN message_sync_sessions s ON s.account=p.account AND s.uid=p.uid
          WHERE p.account=? AND p.uid=?`).get(account, command.uid)
        let cursor: ChatSyncSessionDualTrackCursor
        if (ptsRow) {
          const rev = Number(ptsRow.membership_revision)
          cursor = {
            sessionPts: Math.max(0, Number(ptsRow.session_pts)),
            ready: Number(ptsRow.session_pts_ready) === 1,
            membershipRevision: rev >= 0 ? rev : null,
            membershipRecheckPending: Number(ptsRow.membership_recheck_pending) === 1,
            accessible: ptsRow.accessible === null || ptsRow.accessible === undefined ? null : Number(ptsRow.accessible) !== 0,
            authRevision,
          }
        } else {
          const sessionRow = this.prepare('SELECT accessible FROM message_sync_sessions WHERE account=? AND uid=?').get(account, command.uid)
          cursor = {
            sessionPts: 0,
            ready: false,
            membershipRevision: null,
            membershipRecheckPending: false,
            accessible: sessionRow === undefined ? null : Number(sessionRow.accessible) !== 0,
            authRevision,
          }
        }
        this.db.exec('COMMIT')
        return cursor
      } catch (error) { this.db.exec('ROLLBACK'); throw error }
    }
    if (command.action === 'pending-rechecks') {
      const limit = Math.max(1, Math.min(50, command.limit))
      return this.prepare('SELECT uid,source_key FROM message_sync_session_pts WHERE account=? AND membership_recheck_pending=1 ORDER BY uid LIMIT ?')
        .all(account, limit).map(row => ({ uid: String(row.uid), sourceKey: String(row.source_key) }))
    }
    if (command.action === 'ack') {
      if (!Number.isSafeInteger(command.through) || command.through < 0) return
      // Observe the existing server ACK atomically with stats and unread clearing.
      this.db.exec('BEGIN IMMEDIATE')
      try {
        this.accounting.upsertAck(account, command.sourceKey, command.through, MAX_SESSIONS)
        const session = this.prepare('SELECT scope,uid FROM message_sync_sessions WHERE account=? AND source_key=?').get(account, command.sourceKey)
        if (session) this.prepare('UPDATE message_sync_work SET unread=0 WHERE account=? AND uid=? AND sequence<=?').run(account, String(session.uid), command.through)
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
      return
    }
    if (command.action === 'pending') {
      this.assert(account, command.epoch)
      let sessions: Row[]
      if (command.uid !== undefined) {
        sessions = [{ uid: command.uid }]
      } else {
        const cursor = String(this.get(account).dispatch_uid)
        const select = this.prepare(`SELECT DISTINCT uid FROM message_sync_work WHERE account=? AND pending=1 AND uid>? AND retry_at<=? ORDER BY uid LIMIT ?`)
        sessions = select.all(account, cursor, command.now, 50)
        if (sessions.length < 50) sessions = sessions.concat(this.prepare(`SELECT DISTINCT uid FROM message_sync_work WHERE account=? AND pending=1 AND uid<=? AND retry_at<=? ORDER BY uid LIMIT ?`).all(account, cursor, command.now, 50 - sessions.length))
      }
      const rows: Row[] = [], quota = Math.max(1, Math.floor(Math.min(400, command.limit) / Math.max(1, sessions.length)))
      const pending = this.prepare(`SELECT w.*,s.kind,s.membership FROM message_sync_work w JOIN message_sync_sessions s ON s.account=w.account AND s.uid=w.uid
        WHERE w.account=? AND w.uid=? AND w.pending=1 AND w.retry_at<=? AND s.accessible=1
        AND NOT EXISTS (SELECT 1 FROM message_sync_session_pts p WHERE p.account=w.account AND p.uid=w.uid AND p.membership_recheck_pending=1)
        ORDER BY w.sequence LIMIT ?`)
      for (const session of sessions) rows.push(...pending.all(account, String(session.uid), command.now, quota))
      if (command.uid === undefined && sessions.length) this.prepare('UPDATE message_sync_accounts SET dispatch_uid=? WHERE account=?').run(String(sessions.at(-1)!.uid), account)
      const bySession = new Map<string, { uid: string; kind: number; membership: number; work: ChatSyncWork[] }>()
      for (const r of rows) {
        const uid = String(r.uid), entry = bySession.get(uid) ?? { uid, kind: Number(r.kind), membership: Number(r.membership), work: [] }
        entry.work.push({ id: String(r.id), revision: Number(r.revision), version: Number(r.version), state: r.state as ChatSyncWork['state'], sequence: Number(r.sequence), unread: r.unread === 1 })
        bySession.set(uid, entry)
      }
      return [...bySession.values()]
    }
    if (command.action === 'ranges') {
      this.assert(account, command.epoch)
      const rows = command.uid !== undefined
        ? this.prepare('SELECT uid,position FROM message_sync_sessions WHERE account=? AND uid=? AND accessible=1 LIMIT 1').all(account, command.uid)
        : this.prepare('SELECT uid,position FROM message_sync_sessions WHERE account=? AND accessible=1 ORDER BY uid LIMIT 10000').all(account)
      const resume: Record<string, unknown> = {}, cached: Record<string, Array<{ from: number; to: number }>> = {}
      for (const row of rows) {
        const p = JSON.parse(String(row.position))
        if (p.initialized === true) resume[String(row.uid)] = { cursor: p.cursor, membership_version: p.membership_version }
      }
      // One indexed streaming scan, not one query per conversation.
      const seqs = command.uid !== undefined
        ? this.prepare(`SELECT w.uid,w.sequence FROM message_sync_work w
            JOIN contents c ON c.scope=w.scope AND c.event_id=w.event_id
            JOIN message_sync_sessions s ON s.account=w.account AND s.uid=w.uid
            WHERE w.account=? AND w.uid=? AND s.accessible=1 AND w.pending=0 AND w.state='available' AND w.sequence>0 ORDER BY w.sequence`)
        : this.prepare(`SELECT w.uid,w.sequence FROM message_sync_work w
            JOIN contents c ON c.scope=w.scope AND c.event_id=w.event_id
            JOIN message_sync_sessions s ON s.account=w.account AND s.uid=w.uid
            WHERE w.account=? AND s.accessible=1 AND w.pending=0 AND w.state='available' AND w.sequence>0 ORDER BY w.uid,w.sequence`)
      let count = 0
      const iter = command.uid !== undefined ? seqs.iterate(account, command.uid) : seqs.iterate(account)
      for (const row of iter) {
        const uid = String(row.uid), seq = Number(row.sequence), ranges = cached[uid] ??= [], last = ranges.at(-1)
        if (last && seq <= last.to + 1) last.to = Math.max(last.to, seq)
        else { if (++count > 10000) throw new Error('message-sync-capacity'); ranges.push({ from: seq, to: seq }) }
      }
      return { resume, cached }
    }
    const projections: ChatSyncProjection[] = []
    const unreadPreviews: ChatSyncUnreadPreview[] = []
    const committedGroupBodies: Record<string, string[]> = Object.create(null)
    let affectedSourceKeys: string[] | undefined
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (command.action === 'begin') {
        const epoch = this.reserve()
        this.accounting.ensureAccount(account, epoch)
        const row = this.get(account)
        this.prepare('UPDATE message_sync_accounts SET epoch=? WHERE account=?').run(epoch, account)
        if (!row.active) {
          // Completed read bodies have window-owned retention; retain unread pins.
          const released = this.accounting.deleteReleasedWork(account)
          if (released) this.accounting.deleteOrphanContents()
          // Only unfinished work carries into the new cohort. Rewriting every
          // retained unread row on each realtime hint turns an empty check into
          // a database-size write; settled rows are recognized by stored versions.
          this.prepare('UPDATE message_sync_work SET counted=1,done=0,cycle=? WHERE account=? AND pending=1').run(Number(row.cycle) + 1, account)
          this.prepare('UPDATE message_sync_accounts SET active=1,discovering=1,cycle=cycle+1,total=0,completed=0,terminal=0 WHERE account=?').run(account)
        }
      } else {
        const row = this.assert(account, command.epoch)
        if (command.action === 'manifest' || command.action === 'commit') {
          if (row.checkpoint !== command.expectedCheckpoint || (command.action === 'manifest') !== command.page.manifest) throw new Error('message-sync-checkpoint-stale')
          for (const session of command.page.sessions) {
            const projection = this.applySession(command, session, row, unreadPreviews, committedGroupBodies)
            if (projection.reset || projection.changes.length) projections.push(projection)
          }
          if (command.action === 'manifest') {
            if (!command.scoped && !command.page.hasMore && !command.page.retry && Number(row.pending_account_pts_anchor ?? -1) >= 0) {
              this.accounting.updateAccountCheckpoint(
                account,
                command.page.checkpoint,
                'account_pts=pending_account_pts_anchor,account_pts_ready=1,pending_account_pts_anchor=-1,post_anchor_diff_pending=1',
              )
            } else {
              this.accounting.updateAccountCheckpoint(account, command.page.checkpoint)
            }
          }
        } else if (command.action === 'stage-account-anchor') {
          if (!Number.isSafeInteger(command.anchorHead) || command.anchorHead < 0) throw new Error('Invalid message sync number')
          if (command.rebuildBaseline) {
            this.accounting.updateAccountCheckpoint(
              account,
              '',
              'active=1,discovering=1,account_pts=0,account_pts_ready=0,pending_account_pts_anchor=?,post_anchor_diff_pending=0',
              command.anchorHead,
            )
          } else {
            this.prepare(`UPDATE message_sync_accounts
              SET account_pts=?,account_pts_ready=1,pending_account_pts_anchor=-1,post_anchor_diff_pending=0
              WHERE account=?`).run(command.anchorHead, account)
          }
        } else if (command.action === 'commit-account-diff') {
          affectedSourceKeys = this.applyAccountDiff(command, row, projections)
        } else if (command.action === 'commit-session-diff') {
          this.applySessionDiff(command, row, projections)
        } else if (command.action === 'commit-session-anchor') {
          this.applySessionAnchor(command, row, projections)
        } else if (command.action === 'resolve-recheck') {
          this.applyResolveRecheck(command, row, projections)
        } else if (command.action === 'freeze') {
          const counts = this.prepare('SELECT COALESCE(SUM(counted),0) AS total,COALESCE(SUM(counted*done),0) AS completed,COALESCE(SUM(CASE WHEN state IN (\'removed\',\'restricted\') THEN counted*done ELSE 0 END),0) AS terminal FROM message_sync_work WHERE account=? AND cycle=?').get(account, Number(row.cycle))!
          this.prepare('UPDATE message_sync_accounts SET discovering=0,total=?,completed=?,terminal=? WHERE account=?').run(Number(counts.total), Number(counts.completed), Number(counts.terminal), account)
        } else if (command.action === 'finish') {
          const hasRechecks = this.prepare('SELECT 1 FROM message_sync_session_pts WHERE account=? AND membership_recheck_pending=1 LIMIT 1').get(account) !== undefined
          if (row.discovering || this.status(account).progress.pending || hasRechecks) throw new Error('message-sync-incomplete')
          this.prepare('UPDATE message_sync_accounts SET active=0 WHERE account=?').run(account)
        }
      }
      this.prepare('UPDATE message_sync_accounts SET revision=? WHERE account=?').run(this.reserve(), account)
      this.enforceBudget()
      const result = this.status(account)
      this.db.exec('COMMIT')
      return { ...result, ...(projections.length ? { projections } : {}), ...(unreadPreviews.length ? { unreadPreviews } : {}),
        ...(Object.keys(committedGroupBodies).length ? { committedGroupBodies } : {}),
        ...(affectedSourceKeys?.length ? { affectedSourceKeys } : {}) }
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  private applyAccountDiff(
    command: Extract<ChatSyncCommand, { action: 'commit-account-diff' }>,
    accountRow: Row,
    projections: ChatSyncProjection[],
  ): string[] {
    const { account, page, resolved, workIds, ticket } = command
    if (page.resetRequired) throw new Error('Invalid message sync account-diff commit')
    const currentPts = Math.max(0, Number(accountRow.account_pts ?? 0))
    const currentReady = Number(accountRow.account_pts_ready ?? 0) === 1
    if (currentPts !== command.expectedAccountPts || currentReady !== command.expectedAccountPtsReady) {
      throw new Error('message-sync-stale')
    }
    const defaultPosition = JSON.stringify({ cursor: 0, membership_version: 0, initialized: false })
    const affectedSources = new Set<string>()
    const bySource = new Map<string, ChatSyncProjection>()
    const projectionFor = (sourceKey: string): ChatSyncProjection => {
      let existing = bySource.get(sourceKey)
      if (!existing) {
        existing = { sourceKey, changes: [] }
        bySource.set(sourceKey, existing)
      }
      return existing
    }
    let authorizationChanged = false
    let enqueuedBodyCount = 0
    const cycle = Number(accountRow.cycle)

    const enqueueLiveBody = (uid: string, relUid: string, sequence: number, resetStored = false): void => {
      if (!relUid) return
      const sessionMeta = resolved[uid]
      const identity = workIds[`${uid}:${relUid}`]
      if (!sessionMeta || !identity) throw new Error('message-sync-identity-missing')
      const existingSession = this.prepare('SELECT accessible FROM message_sync_sessions WHERE account=? AND uid=?').get(account, uid)
      if (existingSession && Number(existingSession.accessible) === 0) return
      this.accounting.insertSessionIfMissing(account, uid, sessionMeta.scope, sessionMeta.sourceKey, 0, -1, defaultPosition, 1)
      const existedWork = this.prepare('SELECT 1 FROM message_sync_work WHERE account=? AND uid=? AND id=?').get(account, uid, relUid) !== undefined
      // Preserve session-level CAS: never write account_pts into work.revision.
      this.prepare(`INSERT INTO message_sync_work(
        account,uid,id,scope,event_id,item_key,revision,version,stored_revision,stored_version,state,sequence,unread,cycle,counted,done,pending,attempts,retry_at
      ) VALUES (?,?,?,?,?,?,0,0,-1,-1,'pending',?,1,?,1,0,1,0,0)
      ON CONFLICT(account,uid,id) DO UPDATE SET
        sequence=max(sequence,excluded.sequence),
        stored_revision=CASE WHEN ? THEN -1 ELSE stored_revision END,
        stored_version=CASE WHEN ? THEN -1 ELSE stored_version END,
        state='pending',cycle=excluded.cycle,counted=1,done=0,pending=1,attempts=0,retry_at=0`)
        .run(account, uid, relUid, sessionMeta.scope, identity.eventId, identity.itemKey, sequence, cycle, resetStored ? 1 : 0, resetStored ? 1 : 0)
      if (!existedWork) this.accounting.recordWorkInserted(sessionMeta.scope, relUid, identity.eventId, identity.itemKey)
      enqueuedBodyCount++
    }

    for (const change of page.changes) {
      const uid = change.chatSessionUid
      const sessionMeta = resolved[uid]
      if (sessionMeta?.sourceKey) affectedSources.add(sessionMeta.sourceKey)
      switch (change.opType) {
        case 'direct_message':
        case 'mention':
          enqueueLiveBody(uid, change.relationUid, change.sequence)
          break
        case 'personal_deletion': {
          const action = change.action ?? 'delete'
          if (action === 'restore') {
            enqueueLiveBody(uid, change.relationUid, change.sequence, true)
            break
          }
          if (change.relationUid && sessionMeta) {
            const identity = workIds[`${uid}:${change.relationUid}`]
            if (identity) {
              const exists = this.prepare('SELECT ticket FROM contents WHERE scope=? AND event_id=?').get(sessionMeta.scope, identity.eventId)
              if (exists && Number(exists.ticket) > ticket) throw new Error('message-sync-stale')
              this.accounting.deleteEntriesByEvent(sessionMeta.scope, identity.eventId)
              this.accounting.deleteContentsByEvent(sessionMeta.scope, identity.eventId)
              this.prepare('INSERT OR REPLACE INTO scopes VALUES (?,?)').run(sessionMeta.scope, ticket)
              if (action === 'purge') {
                this.accounting.deleteWorkItem(account, uid, change.relationUid)
              } else {
                this.prepare("UPDATE message_sync_work SET state='removed',pending=0,done=counted,retry_at=0,attempts=0 WHERE account=? AND uid=? AND id=?").run(account, uid, change.relationUid)
              }
              // Personal deletion carries a millisecond timestamp as revision; never emit it as message relation revision
              // so a subsequent restore hydration with relation revision > 0 is not shadowed by the tombstone.
              projectionFor(sessionMeta.sourceKey).changes.push({ itemKey: identity.itemKey, revision: 0, version: 0 })
            }
          }
          break
        }
        case 'read_cursor':
          if (sessionMeta && change.sequence > 0) {
            this.accounting.upsertAck(account, sessionMeta.sourceKey, change.sequence, MAX_SESSIONS)
            this.prepare('UPDATE message_sync_work SET unread=0 WHERE account=? AND uid=? AND sequence<=?').run(account, uid, change.sequence)
          }
          break
        case 'session_preference':
          break
        case 'membership_change': {
          if (!sessionMeta) throw new Error('message-sync-scope-missing')
          authorizationChanged = true
          this.accounting.upsertSessionPts(account, uid, sessionMeta.scope, sessionMeta.sourceKey, 0, 0, -1, 1)
          projectionFor(sessionMeta.sourceKey).reset = 'recheck'
          break
        }
      }
    }

    const nextPts = currentReady ? Math.max(currentPts, page.nextAccountPts) : page.nextAccountPts
    const authDelta = authorizationChanged ? 1 : 0
    this.prepare(`UPDATE message_sync_accounts
      SET account_pts=?,account_pts_ready=1,pending_account_pts_anchor=-1,post_anchor_diff_pending=?,auth_revision=auth_revision+?
      WHERE account=?`).run(nextPts, page.hasMore ? 1 : 0, authDelta, account)
    if (!accountRow.discovering && enqueuedBodyCount > 0) {
      const counts = this.prepare("SELECT COALESCE(SUM(counted),0) AS total,COALESCE(SUM(counted*done),0) AS completed,COALESCE(SUM(CASE WHEN state IN ('removed','restricted') THEN counted*done ELSE 0 END),0) AS terminal FROM message_sync_work WHERE account=? AND cycle=?").get(account, cycle)!
      this.prepare('UPDATE message_sync_accounts SET total=?,completed=?,terminal=? WHERE account=?').run(Number(counts.total), Number(counts.completed), Number(counts.terminal), account)
    }
    if (Number(this.prepare('SELECT COUNT(*) AS n FROM message_sync_work').get()!.n) > MAX_WORK
      || Number(this.prepare('SELECT COUNT(*) AS n FROM message_sync_sessions').get()!.n) > MAX_SESSIONS
      || Number(this.prepare('SELECT COUNT(*) AS n FROM message_sync_session_pts').get()!.n) > MAX_SESSIONS) {
      throw new Error('message-sync-capacity')
    }
    for (const projection of bySource.values()) {
      if (projection.reset || projection.changes.length) projections.push(projection)
    }
    return [...affectedSources]
  }

  private applySessionDiff(
    command: Extract<ChatSyncCommand, { action: 'commit-session-diff' }>,
    accountRow: Row,
    projections: ChatSyncProjection[],
  ): void {
    const { account, expectedCursor, page, scope, sourceKey, workIds, ticket } = command
    if (page.resetRequired) throw new Error('Invalid message sync session-diff commit')
    const currentAuthRev = Math.max(0, Number(accountRow.auth_revision ?? 0))
    if (currentAuthRev !== expectedCursor.authRevision) throw new Error('message-sync-stale')
    const ptsRow = this.prepare('SELECT session_pts,session_pts_ready,membership_revision,membership_recheck_pending FROM message_sync_session_pts WHERE account=? AND uid=?').get(account, page.chatSessionUid)
    const currentPts = ptsRow ? Math.max(0, Number(ptsRow.session_pts)) : 0
    const currentReady = ptsRow ? Number(ptsRow.session_pts_ready) === 1 : false
    const currentRevRaw = ptsRow ? Number(ptsRow.membership_revision) : -1
    const currentRev = currentRevRaw >= 0 ? currentRevRaw : null
    if (currentPts !== expectedCursor.sessionPts || currentReady !== expectedCursor.ready || currentRev !== expectedCursor.membershipRevision) {
      throw new Error('message-sync-stale')
    }
    const fence = Math.max(Number(this.prepare('SELECT fence FROM scopes WHERE scope=?').get(scope)?.fence ?? 0),
      Number(this.prepare('SELECT fence FROM cache_recovery WHERE id=1').get()!.fence))
    if (ticket < fence) throw new Error('message-sync-stale')
    const oldSession = this.prepare('SELECT kind,membership,accessible FROM message_sync_sessions WHERE account=? AND uid=?').get(account, page.chatSessionUid)
    const defaultPosition = JSON.stringify({ cursor: 0, membership_version: 0, initialized: false })

    if (!page.accessible) {
      if (this.hasNewerGrant(scope, ticket)) throw new Error('message-sync-stale')
      this.accounting.deleteEntriesByScope(scope)
      this.accounting.deletePagesByScope(scope)
      this.accounting.deleteContentsByScope(scope)
      this.prepare('INSERT OR REPLACE INTO scopes VALUES (?,?)').run(scope, ticket)
      this.accounting.upsertSession(account, page.chatSessionUid, scope, sourceKey, page.sessionKind, -1, defaultPosition, 0, 'restrict')
      this.accounting.upsertSessionPts(account, page.chatSessionUid, scope, sourceKey, 0, 0, -1, 0)
      this.recordDenial(scope, account, sourceKey)
      this.restrictSession(account, page.chatSessionUid, accountRow)
      if (!oldSession || Number(oldSession.accessible) !== 0) {
        this.prepare('UPDATE message_sync_accounts SET auth_revision=auth_revision+1 WHERE account=?').run(account)
      }
      projections.push({ sourceKey, reset: 'restricted', changes: [] })
      return
    }

    const wasRecheck = Number(ptsRow?.membership_recheck_pending ?? 0) === 1
    const restored = this.confirmAccess(scope, ticket, true)
    const wasRestricted = oldSession !== undefined && Number(oldSession.accessible) === 0
    const recoveredFromRestriction = wasRecheck || restored || wasRestricted
    if (recoveredFromRestriction) {
      // Match applySession recovery semantics so previously restricted work rows are re-hydrated cleanly.
      this.prepare("UPDATE message_sync_work SET stored_revision=-1,stored_version=-1,state='pending',pending=1,retry_at=0 WHERE account=? AND uid=? AND state='restricted'")
        .run(account, page.chatSessionUid)
      projections.push({ sourceKey, reset: 'accessible', changes: [] })
    }
    // When recovering from restriction or completing a membership_change recheck (which can cover an
    // offline leave+rejoin in a single cycle), reset legacy membership_version (JoinAt) to -1 so the
    // next authoritative bodies/manifest response adopts the new JoinAt instead of falsely revoking access.
    this.accounting.upsertSession(account, page.chatSessionUid, scope, sourceKey, page.sessionKind, -1, defaultPosition, 1, 'recover', wasRecheck || wasRestricted)

    const cycle = Number(accountRow.cycle)
    let enqueuedCount = 0
    for (const change of page.changes) {
      const old = this.prepare('SELECT state,revision,pending,stored_version FROM message_sync_work WHERE account=? AND uid=? AND id=?').get(account, page.chatSessionUid, change.relationUid)
      if (old && old.state !== 'restricted' && Number(old.revision) >= change.revision && Number(old.pending) === 0 && Number(old.stored_version) >= 0) continue
      const identity = workIds[`${page.chatSessionUid}:${change.relationUid}`]
      if (!identity) throw new Error('message-sync-identity-missing')
      // Preserve existing record_version; session-diff intentionally omits record_version.
      this.prepare(`INSERT INTO message_sync_work(
        account,uid,id,scope,event_id,item_key,revision,version,stored_revision,stored_version,state,sequence,unread,cycle,counted,done,pending,attempts,retry_at
      ) VALUES (?,?,?,?,?,?,?,0,-1,-1,'pending',?,1,?,1,0,1,0,0)
      ON CONFLICT(account,uid,id) DO UPDATE SET
        revision=max(revision,excluded.revision),sequence=max(sequence,excluded.sequence),state='pending',cycle=excluded.cycle,counted=1,done=0,pending=1,attempts=0,retry_at=0`)
        .run(account, page.chatSessionUid, change.relationUid, scope, identity.eventId, identity.itemKey, change.revision, change.sequence, cycle)
      if (!old) this.accounting.recordWorkInserted(scope, change.relationUid, identity.eventId, identity.itemKey)
      enqueuedCount++
    }

    const nextPts = currentReady ? Math.max(currentPts, page.nextSessionPts) : page.nextSessionPts
    this.accounting.upsertSessionPts(account, page.chatSessionUid, scope, sourceKey, nextPts, 1, page.membershipRevision, 0)
    if (!accountRow.discovering && enqueuedCount > 0) {
      const counts = this.prepare("SELECT COALESCE(SUM(counted),0) AS total,COALESCE(SUM(counted*done),0) AS completed,COALESCE(SUM(CASE WHEN state IN ('removed','restricted') THEN counted*done ELSE 0 END),0) AS terminal FROM message_sync_work WHERE account=? AND cycle=?").get(account, cycle)!
      this.prepare('UPDATE message_sync_accounts SET total=?,completed=?,terminal=? WHERE account=?').run(Number(counts.total), Number(counts.completed), Number(counts.terminal), account)
    }
    if (Number(this.prepare('SELECT COUNT(*) AS n FROM message_sync_work').get()!.n) > MAX_WORK
      || Number(this.prepare('SELECT COUNT(*) AS n FROM message_sync_sessions').get()!.n) > MAX_SESSIONS
      || Number(this.prepare('SELECT COUNT(*) AS n FROM message_sync_session_pts').get()!.n) > MAX_SESSIONS) {
      throw new Error('message-sync-capacity')
    }
  }

  private applySessionAnchor(
    command: Extract<ChatSyncCommand, { action: 'commit-session-anchor' }>,
    accountRow: Row,
    projections: ChatSyncProjection[],
  ): void {
    const { account, uid, scope, sourceKey, sessionKind, headSessionPts, membershipRevision, expectedSessionPts, expectedMembershipRevision, expectedAuthRevision, clearRecheck, ticket } = command
    const fence = Math.max(Number(this.prepare('SELECT fence FROM scopes WHERE scope=?').get(scope)?.fence ?? 0),
      Number(this.prepare('SELECT fence FROM cache_recovery WHERE id=1').get()!.fence))
    if (ticket < fence) throw new Error('message-sync-stale')
    const currentAuthRev = Math.max(0, Number(accountRow.auth_revision ?? 0))
    if (currentAuthRev !== expectedAuthRevision) throw new Error('message-sync-stale')
    const oldSession = this.prepare('SELECT accessible FROM message_sync_sessions WHERE account=? AND uid=?').get(account, uid)
    const ptsRow = this.prepare('SELECT session_pts,membership_revision,membership_recheck_pending FROM message_sync_session_pts WHERE account=? AND uid=?').get(account, uid)
    const currentPts = ptsRow ? Math.max(0, Number(ptsRow.session_pts)) : 0
    const currentRevRaw = ptsRow ? Number(ptsRow.membership_revision) : -1
    const currentRev = currentRevRaw >= 0 ? currentRevRaw : null
    const pendingRecheck = Number(ptsRow?.membership_recheck_pending ?? 0) === 1
    if ((!clearRecheck && pendingRecheck) || currentPts !== expectedSessionPts || currentRev !== expectedMembershipRevision) {
      throw new Error('message-sync-stale')
    }
    const defaultPosition = JSON.stringify({ cursor: 0, membership_version: 0, initialized: false })
    const wasRestricted = oldSession !== undefined && Number(oldSession.accessible) === 0
    this.accounting.upsertSession(account, uid, scope, sourceKey, sessionKind, -1, defaultPosition, 1, 'recover', pendingRecheck || wasRestricted)
    this.accounting.upsertSessionPts(account, uid, scope, sourceKey, headSessionPts, 1, membershipRevision, 0)
    const restored = this.confirmAccess(scope, ticket, true)
    if (pendingRecheck || restored || wasRestricted) {
      this.prepare("UPDATE message_sync_work SET stored_revision=-1,stored_version=-1,state='pending',pending=1,retry_at=0 WHERE account=? AND uid=? AND state='restricted'")
        .run(account, uid)
      projections.push({ sourceKey, reset: 'accessible', changes: [] })
    }
  }

  private applyResolveRecheck(
    command: Extract<ChatSyncCommand, { action: 'resolve-recheck' }>,
    accountRow: Row,
    projections: ChatSyncProjection[],
  ): void {
    const { account, uid, scope, sourceKey, accessible, expectedAuthRevision, ticket } = command
    const fence = Math.max(Number(this.prepare('SELECT fence FROM scopes WHERE scope=?').get(scope)?.fence ?? 0),
      Number(this.prepare('SELECT fence FROM cache_recovery WHERE id=1').get()!.fence))
    if (ticket < fence) throw new Error('message-sync-stale')
    const currentAuthRev = Math.max(0, Number(accountRow.auth_revision ?? 0))
    if (currentAuthRev !== expectedAuthRevision) throw new Error('message-sync-stale')
    const oldSession = this.prepare('SELECT accessible FROM message_sync_sessions WHERE account=? AND uid=?').get(account, uid)
    const defaultPosition = JSON.stringify({ cursor: 0, membership_version: 0, initialized: false })
    if (!accessible) {
      if (this.hasNewerGrant(scope, ticket)) throw new Error('message-sync-stale')
      this.accounting.deleteEntriesByScope(scope)
      this.accounting.deletePagesByScope(scope)
      this.accounting.deleteContentsByScope(scope)
      this.prepare('INSERT OR REPLACE INTO scopes VALUES (?,?)').run(scope, ticket)
      this.accounting.upsertSession(account, uid, scope, sourceKey, 0, -1, defaultPosition, 0, 'restrict')
      this.accounting.upsertSessionPts(account, uid, scope, sourceKey, 0, 0, -1, 0)
      this.recordDenial(scope, account, sourceKey)
      this.restrictSession(account, uid, accountRow)
      if (!oldSession || Number(oldSession.accessible) !== 0) {
        this.prepare('UPDATE message_sync_accounts SET auth_revision=auth_revision+1 WHERE account=?').run(account)
      }
      projections.push({ sourceKey, reset: 'restricted', changes: [] })
      return
    }
    this.accounting.upsertSession(account, uid, scope, sourceKey, 0, -1, defaultPosition, 1, 'recheck_ok')
    this.accounting.upsertSessionPts(account, uid, scope, sourceKey, 0, 0, -1, 0, true)
    this.confirmAccess(scope, ticket, true)
    this.prepare("UPDATE message_sync_work SET stored_revision=-1,stored_version=-1,state='pending',pending=1,retry_at=0 WHERE account=? AND uid=? AND state='restricted'")
      .run(account, uid)
    projections.push({ sourceKey, reset: 'accessible', changes: [] })
  }

  private applySession(command: Extract<ChatSyncCommand, { action: 'manifest' | 'commit' }>, session: ChatSyncSession, accountRow: Row, unreadPreviews: ChatSyncUnreadPreview[], committedGroupBodies: Record<string, string[]>): ChatSyncProjection {
    const { account, ticket, now } = command
    const scope = session.scope!, sourceKey = session.sourceKey!
    if (!scope || !sourceKey) throw new Error('message-sync-scope-missing')
    const oldSession = this.prepare('SELECT * FROM message_sync_sessions WHERE account=? AND uid=?').get(account, session.uid)
    const readThrough = Number(this.prepare('SELECT through FROM message_sync_acks WHERE account=? AND source_key=?').get(account, sourceKey)?.through ?? 0)
    const fence = Math.max(Number(this.prepare('SELECT fence FROM scopes WHERE scope=?').get(scope)?.fence ?? 0),
      Number(this.prepare('SELECT fence FROM cache_recovery WHERE id=1').get()!.fence))
    if (ticket < fence) throw new Error('message-sync-stale')
    const dualTrackPlaceholder = oldSession !== undefined && Number(oldSession.membership) < 0
    if (command.action === 'commit' && (!oldSession || oldSession.accessible === 0 && session.accessible)) throw new Error('message-sync-membership-changed')
    if (command.action === 'commit' && !dualTrackPlaceholder && oldSession?.membership !== session.membership) session = { ...session, accessible: false, work: [] }
    if (!session.accessible && this.hasNewerGrant(scope, ticket)) throw new Error('message-sync-stale')
    const projection: ChatSyncProjection = { sourceKey, changes: [] }
    if (!session.accessible && (oldSession?.accessible !== 0 || this.prepare('SELECT 1 FROM pages WHERE scope=? LIMIT 1').get(scope))) projection.reset = 'restricted'
    else if (session.accessible && oldSession && (oldSession.accessible === 0 || !dualTrackPlaceholder && oldSession.membership !== session.membership)) projection.reset = 'accessible'
    if (projection.reset) {
      // Denial already cleared every old window. A foreground rejoin can commit
      // new structured events before this manifest catches up to the new membership.
      const foregroundRestored = projection.reset === 'accessible' && oldSession?.accessible === 0
        && !this.prepare('SELECT 1 FROM timeline_denied_sources WHERE scope=?').get(scope)
      if (!foregroundRestored) {
        this.accounting.deleteEntriesByScope(scope)
        this.accounting.deletePagesByScope(scope)
        this.accounting.deleteContentsByScope(scope)
      }
      this.prepare('INSERT OR REPLACE INTO scopes VALUES (?,?)').run(scope, ticket)
      this.prepare('UPDATE message_sync_work SET stored_revision=-1,stored_version=-1,pending=1 WHERE account=? AND uid=?').run(account, session.uid)
    }
    if (command.action === 'manifest' || command.action === 'commit' && dualTrackPlaceholder && session.accessible) {
      this.accounting.upsertSession(account, session.uid, scope, sourceKey, session.kind, session.membership, JSON.stringify(session.position), session.accessible ? 1 : 0, 'full')
    }
    if (!session.accessible) {
      if (!projection.reset) this.prepare('INSERT OR REPLACE INTO scopes VALUES (?,?)').run(scope, ticket)
      this.prepare('UPDATE message_sync_session_pts SET session_pts=0,session_pts_ready=0,membership_revision=-1,membership_recheck_pending=0 WHERE account=? AND uid=?').run(account, session.uid)
      this.recordDenial(scope, account, sourceKey)
      this.restrictSession(account, session.uid, accountRow)
      return projection
    }
    const clearedRecheck = Number(this.prepare('UPDATE message_sync_session_pts SET membership_recheck_pending=0 WHERE account=? AND uid=? AND membership_recheck_pending=1').run(account, session.uid).changes) > 0
    if (this.confirmAccess(scope, ticket, true) || clearedRecheck) projection.reset = 'accessible'
    let latestUnread: ChatSyncUnreadPreview | undefined
    for (let work of session.work) {
      const old = this.prepare('SELECT * FROM message_sync_work WHERE account=? AND uid=? AND id=?').get(account, session.uid, work.id)
      const terminal = work.state === 'removed' || work.state === 'restricted'
      const eventId = work.eventId!, itemKey = work.itemKey!
      if (!eventId || !itemKey) throw new Error('message-sync-identity-missing')
      const exists = this.prepare("SELECT version,ticket,json_extract(payload,'$.contentStatus') AS content_status, json_extract(payload,'$.item.messageActionsV2') AS message_actions_v2 FROM contents WHERE scope=? AND event_id=?").get(scope, eventId)
      // Always honor server-computed unread status merged with known read ACK watermarks so
      // previously hydrated messages do not remain pinned as unread indefinitely.
      const unread = work.unread && work.sequence > readThrough
      if (!unread && !old && !exists) {
        // A browser can still be displaying a realtime body that never reached SQLite.
        if (terminal) projection.changes.push({ itemKey, revision: work.revision, version: work.version })
        continue
      }
      if (old && (Number(old.revision) > work.revision || Number(old.version) > work.version)) work = { ...work, revision: Math.max(Number(old.revision), work.revision), version: Math.max(Number(old.version), work.version), state: terminal ? work.state : 'pending' }
      const already = old && old.stored_revision === work.revision && Number(old.stored_version) >= work.version && exists !== undefined && old.pending === 0
      const counted = old !== undefined && old.cycle === accountRow.cycle && old.counted === 1 || command.action === 'manifest' && accountRow.discovering === 1 && !terminal && !already ? 1 : 0
      const done = old !== undefined && old.cycle === accountRow.cycle && old.done === 1 ? 1 : 0
      let committed = terminal || already === true
      if (command.action === 'commit' && work.state === 'available') {
        if (!work.event || work.event.kind !== 'message' || work.event.eventId !== eventId || (work.event.item.recordVersion ?? work.event.item.version ?? 0) < work.version) throw new Error('message-sync-body-incomplete')
        // A later foreground request can still contain an older server version.
        // If its ticket blocks this write, retry instead of acknowledging a body
        // version that was never committed to canonical contents.
        if (exists && Number(exists.ticket) > ticket && (exists.content_status !== 'available' || Number(exists.version) < work.version)) throw new Error('message-sync-stale')
        if (!exists || Number(exists.ticket) <= ticket && Number(exists.version) <= work.version) {
          // Sync bodies omit the capability previously confirmed by the timeline.
          const item = work.event.item.messageActionsV2 === undefined && exists?.message_actions_v2 === 1
            ? { ...work.event.item, messageActionsV2: true } : work.event.item
          const event = item === work.event.item ? work.event : { ...work.event, item }
          this.accounting.upsertContent(scope, eventId, 'messages', JSON.stringify(event), work.version, ticket, false)
          if (session.kind === 2) (committedGroupBodies[session.uid] ??= []).push(work.id)
          if (unread && work.unread && work.sequence > (latestUnread?.sequence ?? 0)) {
            latestUnread = { uid: session.uid, sourceKey, sequence: work.sequence, item }
          }
          // Newly downloaded tails already use the committed-body wakeup; also publish restored
          // dual-track bodies (`old.state === 'pending'`) so browsers clear any deletion tombstone.
          if (exists || Number(old?.stored_revision ?? -1) >= 0 || old?.state === 'pending') {
            projection.changes.push({ itemKey, revision: work.revision, version: work.version, item })
          }
        }
        committed = true
      } else if (terminal) {
        if (exists && Number(exists.ticket) > ticket) throw new Error('message-sync-stale')
        this.accounting.deleteEntriesByEvent(scope, eventId)
        this.accounting.deleteContentsByEvent(scope, eventId)
        this.prepare('INSERT OR REPLACE INTO scopes VALUES (?,?)').run(scope, ticket)
        if (exists || old?.state === 'available') projection.changes.push({ itemKey, revision: work.revision, version: work.version })
      }
      const attempts = committed || command.action === 'manifest' ? Number(old?.attempts ?? 0) : Math.min(6, Number(old?.attempts ?? 0) + 1)
      const retry = committed ? 0 : command.action === 'commit' ? now + 1000 * 2 ** attempts
        : old && old.revision === work.revision && old.version === work.version ? Number(old.retry_at) : 0
      this.prepare(`INSERT INTO message_sync_work(account,uid,id,scope,event_id,item_key,revision,version,stored_revision,stored_version,state,sequence,unread,cycle,counted,done,pending,attempts,retry_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account,uid,id) DO UPDATE SET revision=excluded.revision,version=excluded.version,stored_revision=excluded.stored_revision,
        stored_version=excluded.stored_version,state=excluded.state,sequence=max(sequence,excluded.sequence),unread=excluded.unread,cycle=excluded.cycle,counted=excluded.counted,
        done=excluded.done,pending=excluded.pending,attempts=excluded.attempts,retry_at=excluded.retry_at`).run(account, session.uid, work.id, scope, eventId, itemKey,
        work.revision, work.version, committed ? work.revision : Number(old?.stored_revision ?? -1), committed ? work.version : Number(old?.stored_version ?? -1), work.state, work.sequence, unread ? 1 : 0,
        Number(accountRow.cycle), counted, committed && counted ? 1 : done, committed ? 0 : 1, attempts, retry)
      if (!old) this.accounting.recordWorkInserted(scope, work.id, eventId, itemKey)
      if (committed && counted && !done && !accountRow.discovering) this.prepare('UPDATE message_sync_accounts SET completed=completed+1,terminal=terminal+? WHERE account=?').run(terminal ? 1 : 0, account)
    }
    if (latestUnread) unreadPreviews.push(latestUnread)
    if (Number(this.prepare('SELECT COUNT(*) AS n FROM message_sync_work').get()!.n) > MAX_WORK || Number(this.prepare('SELECT COUNT(*) AS n FROM message_sync_sessions').get()!.n) > MAX_SESSIONS) throw new Error('message-sync-capacity')
    return projection
  }
  hasNewerGrant(scope: string, ticket: number): boolean {
    return Number(this.prepare('SELECT ticket FROM timeline_access_grants WHERE scope=?').get(scope)?.ticket ?? 0) > ticket
  }
  confirmAccess(scope: string, ticket: number, membership = false): boolean {
    this.prepare(`INSERT INTO timeline_access_grants VALUES (?,?) ON CONFLICT(scope) DO UPDATE SET ticket=excluded.ticket
      WHERE timeline_access_grants.ticket<excluded.ticket`).run(scope, ticket)
    const restored = Number(this.prepare('DELETE FROM timeline_denied_sources WHERE scope=?').run(scope).changes) > 0
    if (membership || --this.grantsUntilPrune > 0) return restored
    this.grantsUntilPrune = 128
    // Keep proof for every retained window and membership. Bound proof for evicted scopes.
    const cutoff = this.prepare('SELECT ticket FROM timeline_access_grants ORDER BY ticket DESC LIMIT 1 OFFSET 1024').get()
    if (cutoff) this.prepare(`DELETE FROM timeline_access_grants WHERE ticket<=?
      AND NOT EXISTS (SELECT 1 FROM message_sync_sessions s WHERE s.scope=timeline_access_grants.scope)
      AND NOT EXISTS (SELECT 1 FROM pages p WHERE p.scope=timeline_access_grants.scope)`).run(cutoff.ticket!)
    return restored
  }
  private recordDenial(scope: string, account: string, sourceKey: string): void {
    this.prepare('INSERT OR REPLACE INTO timeline_denied_sources VALUES (?,?,?)').run(scope, account, sourceKey)
  }
  denyScope(scope: string, identity?: { account: string; sourceKey: string }): void {
    const session = this.prepare('SELECT account,uid,source_key FROM message_sync_sessions WHERE scope=?').get(scope)
    if (identity) this.recordDenial(scope, identity.account, identity.sourceKey)
    else if (session) this.recordDenial(scope, String(session.account), String(session.source_key))
    if (session) this.restrictSession(String(session.account), String(session.uid), this.get(String(session.account)))
  }
  private restrictSession(account: string, uid: string, accountRow: Row): void {
    this.prepare('UPDATE message_sync_sessions SET accessible=0 WHERE account=? AND uid=?').run(account, uid)
    const unsettled = this.prepare('SELECT COUNT(*) AS n FROM message_sync_work WHERE account=? AND uid=? AND counted=1 AND done=0 AND cycle=?').get(account, uid, Number(accountRow.cycle))!
    this.prepare("UPDATE message_sync_work SET pending=0,state='restricted',stored_revision=revision,stored_version=version,done=counted WHERE account=? AND uid=?").run(account, uid)
    if (!accountRow.discovering) this.prepare('UPDATE message_sync_accounts SET completed=completed+?,terminal=terminal+? WHERE account=?').run(Number(unsettled.n), Number(unsettled.n), account)
  }
  retire(scope: string, eventId?: string): void {
    this.invalidate(scope, undefined, eventId)
    this.accounting.deleteContentsByScopeSource(scope, 'messages', eventId)
  }
  invalidate(scope: string, itemKey?: string, eventId?: string): void {
    if (!this.prepare('SELECT 1 FROM message_sync_sessions WHERE scope=? AND accessible=1').get(scope)) return
    const filter = itemKey ? ' AND item_key=?' : eventId ? ' AND event_id=?' : ''
    const key = itemKey || eventId
    this.prepare(`UPDATE message_sync_work SET pending=1,stored_revision=-1,retry_at=0 WHERE scope=?${filter}`).run(...(key ? [scope, key] : [scope]))
  }
  private read(scope: string, limit: number, anchorId?: string, before?: number, excludeWindowRevision?: number, displayBefore?: true | ChatSyncDisplayEdge): ChatSyncLocalPage | undefined {
    limit = Math.max(1, Math.min(100, limit))
    if (this.isRecheckPending(scope)) return undefined
    const session = this.prepare('SELECT accessible FROM message_sync_sessions WHERE scope=?').get(scope)
    if (!session?.accessible) return undefined
    const order = bodyDisplayKey('c.')
    let anchor: Row | undefined
    if (anchorId) {
      // Separate identity lookups keep each existing key indexed. A mixed OR
      // with JSON extraction otherwise scans every retained body in the chat.
      // CROSS JOIN keeps the selective record lookup ahead of the retention join.
      anchor = this.prepare(`SELECT w.sequence,${order} AS display_key FROM message_sync_work w JOIN contents c ON c.scope=w.scope AND c.event_id=w.event_id
        WHERE w.scope=? AND w.event_id=? AND w.stored_version>=0 AND w.state IN ('available','pending','missing') AND json_extract(c.payload,'$.contentStatus')='available' LIMIT 1`).get(scope, anchorId)
        ?? this.prepare(`SELECT w.sequence,${order} AS display_key FROM message_sync_work w JOIN contents c ON c.scope=w.scope AND c.event_id=w.event_id
          WHERE w.scope=? AND w.item_key=? AND w.stored_version>=0 AND w.state IN ('available','pending','missing') AND json_extract(c.payload,'$.contentStatus')='available' LIMIT 1`).get(scope, anchorId)
        ?? this.prepare(`SELECT w.sequence,${order} AS display_key FROM contents c CROSS JOIN message_sync_work w ON w.scope=c.scope AND w.event_id=c.event_id
          WHERE c.scope=? AND c.source='messages' AND json_extract(c.payload,'$.item.itemUid')=? AND w.stored_version>=0 AND w.state IN ('available','pending','missing') AND json_extract(c.payload,'$.contentStatus')='available' LIMIT 1`).get(scope, anchorId)
      if (!anchor) return undefined
    }
    const upper = before ?? (anchor ? Number(anchor.sequence) + Math.floor(limit / 2) + 1 : Number.MAX_SAFE_INTEGER)
    // Up to one retained foreground window (2,000 indexed entries). Exclude
    // its identities before LIMIT so duplicates cannot starve continuation.
    const base = excludeWindowRevision === undefined ? undefined : this.prepare(
      'SELECT request,ticket FROM pages WHERE scope=? AND latest=1 ORDER BY ticket DESC LIMIT 1').get(scope)
    if (excludeWindowRevision !== undefined && base?.ticket !== excludeWindowRevision) throw new Error('message-sync-stale')
    const excludeWindow = base ? 'AND w.event_id NOT IN (SELECT event_id FROM entries WHERE scope=? AND request=?)' : ''
    const baseArgs = base ? [scope, String(base.request)] : []
    // New latest pages and their continuations seek in display order. Sequence
    // remains the read/ACK coordinate, and the cursor for older installed clients.
    const retainedBodies = `FROM contents c INDEXED BY contents_message_display_key
        CROSS JOIN message_sync_work w ON w.scope=c.scope AND w.event_id=c.event_id
        WHERE c.scope=? AND c.source='messages' AND json_extract(c.payload,'$.contentStatus')='available'
        AND w.stored_version>=0 AND w.state IN ('available','pending','missing')`
    // Locate the upper neighbor of an offline anchor with one bounded forward
    // seek, then read this page with the same descending seek used for pagination.
    const upperNeighbor = anchor && displayBefore === true ? this.prepare(`SELECT ${order} AS edge ${retainedBodies}
      AND ${order}>? ORDER BY ${order} ASC LIMIT 1 OFFSET ?`).get(scope, String(anchor.display_key), Math.floor(limit / 2)) : undefined
    const rows = displayBefore
      ? this.prepare(`SELECT c.payload,w.sequence,c.ticket ${retainedBodies} ${excludeWindow}
          ${upperNeighbor ? `AND ${order}<?` : displayBefore === true ? '' : `AND ${order}<${displayKey('?', '?', '?')}`}
          ORDER BY ${order} DESC LIMIT ?`)
        .all(scope, ...baseArgs, ...(upperNeighbor ? [String(upperNeighbor.edge)] : displayBefore === true ? [] : displayBefore), limit + 1)
      : this.prepare(`SELECT c.payload,w.sequence,c.ticket FROM message_sync_work w JOIN contents c ON c.scope=w.scope AND c.event_id=w.event_id
          WHERE w.scope=? AND w.stored_version>=0 AND w.state IN ('available','pending','missing') AND json_extract(c.payload,'$.contentStatus')='available'
          AND w.sequence<? ORDER BY w.sequence DESC LIMIT ?`).all(scope, upper, limit + 1)
    if (!rows.length) return undefined
    const selected: Row[] = []; let bytes = 0
    for (const row of rows.slice(0, limit)) {
      bytes += Buffer.byteLength(String(row.payload))
      if (bytes > 3 * 1024 * 1024) break
      selected.push(row)
    }
    if (!selected.length) throw new Error('message-sync-capacity')
    if (anchor && !selected.some(row => row.sequence === anchor!.sequence)) return undefined
    selected.reverse()
    const events = selected.map(row => JSON.parse(String(row.payload)) as ArkmeUnifiedTimelineEvent)
    return { events, revision: Math.max(...selected.map(row => Number(row.ticket))), ...(rows.length > selected.length ? { before: Number(selected[0]!.sequence) } : {}) }
  }
}
