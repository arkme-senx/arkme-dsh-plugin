// PARITY_SPEC: docs/feature-parity/desktop-send-to-self-instant-offline.md (跨端对齐必读：桌面端「发给自己」SQLite 本地秒开、离线读写与隐私锁硬过滤契约)
import type { DatabaseSync } from 'node:sqlite'
import type { ArkmeTimelineCursor, ArkmeTimelineItem, ArkmeTimelinePage } from './types.js'

type Boundary = { sendAtMillis: number; itemUid: string }
const MAX_ROWS = 2000
const MAX_BYTES = 8 * 1024 * 1024
const MAX_ROW_BYTES = 256 * 1024

/** Authorized home pages and receipts for the current user’s own record-only creates. */
export class SelfFeedCache {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS self_feed_rows (
        environment TEXT NOT NULL, user_id INTEGER NOT NULL, uid TEXT NOT NULL, at INTEGER NOT NULL,
        body TEXT NOT NULL, bytes INTEGER NOT NULL, ticket INTEGER NOT NULL,
        PRIMARY KEY(environment,user_id,uid)
      );
      CREATE INDEX IF NOT EXISTS self_feed_order ON self_feed_rows(environment,user_id,at DESC,uid DESC);
      CREATE TABLE IF NOT EXISTS self_feed_flights (ticket INTEGER PRIMARY KEY AUTOINCREMENT,environment TEXT NOT NULL,user_id INTEGER NOT NULL,write_uid TEXT);
      CREATE TABLE IF NOT EXISTS self_feed_ranges (
        ticket INTEGER PRIMARY KEY, environment TEXT NOT NULL,user_id INTEGER NOT NULL,
        upper_at INTEGER, upper_id TEXT, lower_at INTEGER, lower_id TEXT
      );
      CREATE TABLE IF NOT EXISTS self_feed_locks (environment TEXT,user_id INTEGER,uid TEXT,PRIMARY KEY(environment,user_id,uid));
      CREATE TABLE IF NOT EXISTS self_feed_deletions (environment TEXT,user_id INTEGER,uid TEXT,version INTEGER NOT NULL,PRIMARY KEY(environment,user_id,uid));
      CREATE TABLE IF NOT EXISTS self_feed_min_versions (environment TEXT NOT NULL,user_id INTEGER NOT NULL,uid TEXT NOT NULL,version INTEGER NOT NULL,PRIMARY KEY(environment,user_id,uid));
      CREATE TABLE IF NOT EXISTS self_feed_heads (environment TEXT,user_id INTEGER,ticket INTEGER,first_uid TEXT,PRIMARY KEY(environment,user_id));
    `)
    if (!db.prepare('PRAGMA table_info(self_feed_flights)').all().some(column => column.name === 'write_uid')) {
      db.exec('ALTER TABLE self_feed_flights ADD COLUMN write_uid TEXT')
    }
    db.exec('CREATE INDEX IF NOT EXISTS self_feed_flights_scope ON self_feed_flights(environment,user_id,ticket DESC)')
  }

  reserve(environment: string, user: number, writeUid?: string): number {
    const ticket = Number(this.db.prepare('INSERT INTO self_feed_flights(environment,user_id,write_uid) VALUES(?,?,?)')
      .run(environment, user, writeUid ?? null).lastInsertRowid)
    this.db.prepare(`DELETE FROM self_feed_flights WHERE ticket IN (SELECT ticket FROM self_feed_flights
      WHERE environment=? AND user_id=? AND (write_uid IS NULL)=? ORDER BY ticket DESC LIMIT -1 OFFSET 128)`)
      .run(environment, user, writeUid === undefined ? 1 : 0)
    return ticket
  }

  release(environment: string, user: number, ticket: number): void {
    this.db.prepare('DELETE FROM self_feed_flights WHERE environment=? AND user_id=? AND ticket=?').run(environment, user, ticket)
  }

  invalidate(environment: string, user: number, ids?: readonly string[]): void {
    if (ids && !ids.length) return
    this.db.exec('SAVEPOINT invalidate_self_feed')
    try {
      this.db.prepare(`DELETE FROM self_feed_flights WHERE environment=? AND user_id=?
        ${ids ? 'AND (write_uid IS NULL OR write_uid IN (SELECT value FROM json_each(?)))' : ''}`)
        .run(environment, user, ...(ids ? [JSON.stringify(ids)] : []))
      if (ids) {
        this.db.prepare('DELETE FROM self_feed_rows WHERE environment=? AND user_id=? AND uid IN (SELECT value FROM json_each(?))')
          .run(environment, user, JSON.stringify(ids))
      } else {
        this.db.prepare('DELETE FROM self_feed_rows WHERE environment=? AND user_id=?').run(environment, user)
        this.db.prepare('DELETE FROM self_feed_heads WHERE environment=? AND user_id=?').run(environment, user)
      }
      this.db.prepare('DELETE FROM self_feed_ranges WHERE environment=? AND user_id=?').run(environment, user)
      this.db.exec('RELEASE invalidate_self_feed')
    } catch (error) {
      this.db.exec('ROLLBACK TO invalidate_self_feed; RELEASE invalidate_self_feed')
      throw error
    }
  }

  recordDeletions(environment: string, user: number, items: readonly {recordUid: string; version: number; result: string}[]): void {
    const hidden = items.filter(item => item.result === 'deleted' || item.result === 'unknown')
    if (!hidden.length) return
    this.db.exec('SAVEPOINT delete_self_records')
    try {
      const put = this.db.prepare(`INSERT INTO self_feed_deletions VALUES(?,?,?,?) ON CONFLICT(environment,user_id,uid)
        DO UPDATE SET version=max(version,excluded.version)`)
      for (const item of hidden) {
        // An uncertain write may be disproved by an authorized read of the same version.
        put.run(environment, user, item.recordUid, item.result === 'deleted' ? item.version : item.version - 1)
      }
      this.invalidate(environment, user, hidden.map(item => item.recordUid))
      this.db.exec('RELEASE delete_self_records')
    } catch (error) {
      this.db.exec('ROLLBACK TO delete_self_records; RELEASE delete_self_records')
      throw error
    }
  }

  /**
   * Reconciles a personal record send receipt whose server record was already edited (v2+)
   * or deleted/non-active directly in the disk cache, invalidating stale in-flight tickets:
   * - Active edit receipt (status === 1, version V >= 2): evicts cached rows with version <= V - 1
   *   (or pending copies) and raises self_feed_min_versions to V - 1 (without marking the active
   *   record deleted in self_feed_deletions, so active progressive attachment tasks remain visible
   *   and retryable while stale v1 commits/acknowledgements are blocked).
   * - Deletion receipt (status !== 1, version V): evicts cached rows with version <= V and records
   *   a self_feed_deletions floor at V, preserving strictly newer restored rows (> V) via a version
   *   floor instead of hiding them.
   */
  reconcileSupersededReceipt(environment: string, user: number, recordUid: string, status: number, version?: number): void {
    if (!recordUid) return
    const deleted = status !== 1
    const normalizedVersion = typeof version === 'number' && Number.isSafeInteger(version) && version > 0 ? version : undefined
    const staleThreshold = deleted ? (normalizedVersion ?? 1) : (normalizedVersion !== undefined ? normalizedVersion - 1 : 1)
    this.db.exec('SAVEPOINT reconcile_self_feed_receipt')
    try {
      const existingRow = this.db.prepare('SELECT body FROM self_feed_rows WHERE environment=? AND user_id=? AND uid=?')
        .get(environment, user, recordUid) as { body: string } | undefined
      let preserveNewerRow = false
      if (existingRow !== undefined) {
        try {
          const parsed = JSON.parse(existingRow.body) as Partial<ArkmeTimelineItem>
          const rawVersion = parsed.recordVersion ?? parsed.version
          const existingVersion = typeof rawVersion === 'number' && Number.isSafeInteger(rawVersion) && rawVersion > 0 ? rawVersion : 0
          const isPendingCopy = parsed.status === 0
            || parsed.awaitingTimelineProjection === true
            || parsed.localState === 'pending'
            || parsed.localState === 'failed'
          preserveNewerRow = !isPendingCopy && existingVersion > staleThreshold
        } catch {
          preserveNewerRow = false
        }
      }
      if (preserveNewerRow) {
        this.db.prepare('DELETE FROM self_feed_flights WHERE environment=? AND user_id=? AND write_uid=?')
          .run(environment, user, recordUid)
        this.db.prepare(`INSERT INTO self_feed_min_versions VALUES(?,?,?,?) ON CONFLICT(environment,user_id,uid)
          DO UPDATE SET version=max(version,excluded.version)`)
          .run(environment, user, recordUid, staleThreshold)
      } else {
        this.db.prepare('DELETE FROM self_feed_flights WHERE environment=? AND user_id=? AND (write_uid IS NULL OR write_uid=?)')
          .run(environment, user, recordUid)
        this.db.prepare('DELETE FROM self_feed_ranges WHERE environment=? AND user_id=?')
          .run(environment, user)
        if (deleted) {
          this.db.prepare(`INSERT INTO self_feed_deletions VALUES(?,?,?,?) ON CONFLICT(environment,user_id,uid)
            DO UPDATE SET version=max(version,excluded.version)`)
            .run(environment, user, recordUid, staleThreshold)
        } else {
          this.db.prepare(`INSERT INTO self_feed_min_versions VALUES(?,?,?,?) ON CONFLICT(environment,user_id,uid)
            DO UPDATE SET version=max(version,excluded.version)`)
            .run(environment, user, recordUid, staleThreshold)
        }
        if (existingRow !== undefined) {
          this.db.prepare('DELETE FROM self_feed_rows WHERE environment=? AND user_id=? AND uid=?')
            .run(environment, user, recordUid)
        }
      }
      this.db.exec('RELEASE reconcile_self_feed_receipt')
    } catch (error) {
      this.db.exec('ROLLBACK TO reconcile_self_feed_receipt; RELEASE reconcile_self_feed_receipt')
      throw error
    }
  }

  needsDeletionTrim(environment: string, user: number): boolean {
    return !!this.db.prepare('SELECT 1 FROM self_feed_deletions WHERE environment=? AND user_id=? LIMIT 1 OFFSET ?')
      .get(environment, user, MAX_ROWS)
      || !!this.db.prepare('SELECT 1 FROM self_feed_min_versions WHERE environment=? AND user_id=? LIMIT 1 OFFSET ?')
        .get(environment, user, MAX_ROWS)
  }

  trimDeletions(environment: string, user: number, retainedTaskUids: readonly string[]): void {
    // Failed sends have no expiry. Retain their individual suppression until
    // both durable send owners stop referencing them; other old deletes can go.
    this.db.prepare(`DELETE FROM self_feed_deletions WHERE environment=? AND user_id=?
      AND rowid IN (SELECT rowid FROM self_feed_deletions WHERE environment=? AND user_id=? ORDER BY rowid DESC LIMIT -1 OFFSET ?)
      AND uid NOT IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM record_cache WHERE user_id=self_feed_deletions.user_id
        AND record_uid=self_feed_deletions.uid AND sync_state IN ('pending','failed'))`)
      .run(environment, user, environment, user, MAX_ROWS, JSON.stringify(retainedTaskUids))
    this.db.prepare(`DELETE FROM self_feed_min_versions WHERE environment=? AND user_id=?
      AND rowid IN (SELECT rowid FROM self_feed_min_versions WHERE environment=? AND user_id=? ORDER BY rowid DESC LIMIT -1 OFFSET ?)`)
      .run(environment, user, environment, user, MAX_ROWS)
  }

  updateLocks(environment: string, user: number, locked: ReadonlySet<string>): void {
    // Keep the last complete permission snapshot across restart, even if a
    // protected record exists only in the send ledger after a lost receipt.
    const ids = JSON.stringify([...locked])
    this.db.exec('SAVEPOINT update_self_feed_locks')
    try {
      this.db.prepare('DELETE FROM self_feed_locks WHERE environment=? AND user_id=? AND uid NOT IN (SELECT value FROM json_each(?))')
        .run(environment, user, ids)
      this.db.prepare('INSERT OR IGNORE INTO self_feed_locks SELECT ?,?,value FROM json_each(?)').run(environment, user, ids)
      if (locked.size) this.db.prepare('DELETE FROM self_feed_rows WHERE environment=? AND user_id=? AND uid IN (SELECT value FROM json_each(?))')
        .run(environment, user, ids)
      this.db.exec('RELEASE update_self_feed_locks')
    } catch (error) {
      this.db.exec('ROLLBACK TO update_self_feed_locks; RELEASE update_self_feed_locks')
      throw error
    }
  }

  /** Atomically add newly discovered locks and purge matching cached rows without removing existing persisted locks. */
  addLocks(environment: string, user: number, locked: Iterable<string>): void {
    const normalized = [...new Set([...locked].map(uid => uid.trim()).filter(Boolean))]
    if (normalized.length === 0) return
    const ids = JSON.stringify(normalized)
    this.db.exec('SAVEPOINT add_self_feed_locks')
    try {
      this.db.prepare('INSERT OR IGNORE INTO self_feed_locks SELECT ?,?,value FROM json_each(?)').run(environment, user, ids)
      this.db.prepare('DELETE FROM self_feed_rows WHERE environment=? AND user_id=? AND uid IN (SELECT value FROM json_each(?))')
        .run(environment, user, ids)
      this.db.exec('RELEASE add_self_feed_locks')
    } catch (error) {
      this.db.exec('ROLLBACK TO add_self_feed_locks; RELEASE add_self_feed_locks')
      throw error
    }
  }

  lockedSubset(environment: string, user: number, ids: readonly string[]): Set<string> {
    return new Set(this.db.prepare('SELECT uid FROM self_feed_locks WHERE environment=? AND user_id=? AND uid IN (SELECT value FROM json_each(?))')
      .all(environment, user, JSON.stringify(ids)).map(row => String(row.uid)))
  }

  hiddenLocalSubset(environment: string, user: number, ids: readonly string[]): Set<string> {
    if (!ids.length) return new Set()
    const keys = JSON.stringify(ids)
    const rows = this.db.prepare(`WITH wanted AS (SELECT value FROM json_each(?))
      SELECT uid FROM self_feed_locks WHERE environment=? AND user_id=? AND uid IN wanted
      UNION ALL SELECT uid FROM self_feed_deletions WHERE environment=? AND user_id=? AND uid IN wanted`)
      .all(keys, environment, user, environment, user)
    return new Set(rows.map(row => String(row.uid)))
  }

  commit(environment: string, user: number, ticket: number, before: ArkmeTimelineCursor | undefined,
    page: Pick<ArkmeTimelinePage, 'items' | 'nextCursor' | 'hasMore'>): boolean {
    const upper = before?.sendAtMillis !== undefined && before.itemUid ? before : undefined
    const end = page.nextCursor
    if (page.hasMore && (!end?.itemUid || !Number.isSafeInteger(end.sendAtMillis))) {
      this.release(environment, user, ticket)
      return false
    }
    this.db.exec('SAVEPOINT commit_self_feed')
    try {
      // Only overlapping newer reads supersede this one. Initial and older pages
      // may commit in either order, including pages from independent windows.
      const lower = page.hasMore ? end : undefined
      const newer = this.db.prepare(`SELECT 1 FROM self_feed_ranges WHERE environment=? AND user_id=? AND ticket>?
        ${upper ? 'AND (lower_at IS NULL OR (lower_at,lower_id)<(?,?))' : ''}
        ${lower ? 'AND (upper_at IS NULL OR (upper_at,upper_id)>(?,?))' : ''} LIMIT 1`).get(
          environment, user, ticket, ...(upper ? [upper.sendAtMillis!, upper.itemUid!] : []),
          ...(lower ? [lower.sendAtMillis!, lower.itemUid!] : []))
      const claimed = this.db.prepare('DELETE FROM self_feed_flights WHERE environment=? AND user_id=? AND ticket=?').run(environment, user, ticket)
      const ids = page.items.map(item => item.itemUid)
      const deletions = this.db.prepare(`SELECT uid,version FROM self_feed_deletions
        WHERE environment=? AND user_id=? AND uid IN (SELECT value FROM json_each(?))`).all(environment, user, JSON.stringify(ids))
      const minVersions = this.db.prepare(`SELECT uid,version FROM self_feed_min_versions
        WHERE environment=? AND user_id=? AND uid IN (SELECT value FROM json_each(?))`).all(environment, user, JSON.stringify(ids))
      const versions = new Map(page.items.map(item => [item.itemUid, item.recordVersion ?? item.version ?? 0]))
      const publish = !!claimed.changes && !newer && !this.lockedSubset(environment, user, ids).size
        && deletions.every(row => (versions.get(String(row.uid)) ?? 0) > Number(row.version))
        && minVersions.every(row => (versions.get(String(row.uid)) ?? 0) > Number(row.version))
      if (publish) {
        if (deletions.length) {
          // Keep the cleared deletion version as a persistent min-version floor so higher-ticket
          // stale pages read before deletion/restore cannot overwrite the restored record.
          const keepFloor = this.db.prepare(`INSERT INTO self_feed_min_versions VALUES(?,?,?,?)
            ON CONFLICT(environment,user_id,uid) DO UPDATE SET version=max(version,excluded.version)`)
          for (const row of deletions) {
            keepFloor.run(environment, user, String(row.uid), Number(row.version))
          }
          this.db.prepare(`DELETE FROM self_feed_deletions WHERE environment=? AND user_id=?
            AND uid IN (SELECT value FROM json_each(?))`).run(environment, user, JSON.stringify(ids))
        }
        this.db.prepare('INSERT INTO self_feed_ranges VALUES(?,?,?,?,?,?,?)').run(ticket, environment, user,
          upper?.sendAtMillis ?? null, upper?.itemUid ?? null, lower?.sendAtMillis ?? null, lower?.itemUid ?? null)
        // A late request older than the bounded ordering log must revalidate.
        const cutoff = this.db.prepare('SELECT ticket FROM self_feed_ranges ORDER BY ticket DESC LIMIT 1 OFFSET 128').get()?.ticket
        if (cutoff !== undefined) {
          this.db.prepare(`DELETE FROM self_feed_flights WHERE write_uid IS NULL AND EXISTS (SELECT 1 FROM self_feed_ranges AS r WHERE
            r.environment=self_feed_flights.environment AND r.user_id=self_feed_flights.user_id AND r.ticket>self_feed_flights.ticket AND r.ticket<=?)`).run(cutoff)
          this.db.prepare('DELETE FROM self_feed_ranges WHERE ticket<=?').run(cutoff)
        }
        this.db.prepare(`DELETE FROM self_feed_ranges WHERE environment=? AND user_id=? AND NOT EXISTS (
          SELECT 1 FROM self_feed_flights WHERE environment=? AND user_id=? AND write_uid IS NULL AND ticket<self_feed_ranges.ticket)`).run(environment,user,environment,user)
        if (!upper) {
          this.db.prepare('INSERT OR REPLACE INTO self_feed_heads VALUES(?,?,?,?)').run(environment, user, ticket, page.items[0]?.itemUid ?? null)
          this.db.prepare('DELETE FROM self_feed_heads WHERE rowid IN (SELECT rowid FROM self_feed_heads ORDER BY ticket DESC LIMIT -1 OFFSET 256)').run()
        }
        this.db.prepare(`DELETE FROM self_feed_rows WHERE environment=? AND user_id=? AND ticket<=?
          ${upper ? 'AND (at,uid)<(?,?)' : ''} ${page.hasMore ? 'AND (at,uid)>=(?,?)' : ''}`)
          .run(environment, user, ticket, ...(upper ? [upper.sendAtMillis!, upper.itemUid!] : []),
            ...(page.hasMore ? [end!.sendAtMillis!, end!.itemUid!] : []))
        const put = this.db.prepare(`INSERT INTO self_feed_rows(environment,user_id,uid,at,body,bytes,ticket) VALUES(?,?,?,?,?,?,?)
          ON CONFLICT(environment,user_id,uid) DO UPDATE SET at=excluded.at,body=excluded.body,bytes=excluded.bytes,ticket=excluded.ticket
          WHERE self_feed_rows.ticket<=excluded.ticket`)
        for (const item of page.items) {
          if (!item.itemUid || !Number.isSafeInteger(item.sendAtMillis)) continue
          const body = JSON.stringify(item)
          const bytes = Buffer.byteLength(body)
          if (bytes <= MAX_ROW_BYTES) put.run(environment, user, item.itemUid, item.sendAtMillis, body, bytes, ticket)
        }
        this.trimRows()
      }
      this.db.exec('RELEASE commit_self_feed')
      return publish
    } catch (error) {
      this.db.exec('ROLLBACK TO commit_self_feed; RELEASE commit_self_feed')
      throw error
    }
  }

  private trimRows(): void {
    const size = this.db.prepare('SELECT count(*) AS n, sum(bytes) AS bytes FROM self_feed_rows').get()!
    if (Number(size.n) > MAX_ROWS || Number(size.bytes) > MAX_BYTES) this.db.prepare(`DELETE FROM self_feed_rows WHERE rowid IN (
      SELECT rowid FROM (SELECT rowid, row_number() OVER ordered AS n, sum(bytes) OVER ordered AS bytes_total
        FROM self_feed_rows WINDOW ordered AS (ORDER BY at DESC,uid DESC,ticket DESC,rowid DESC ROWS UNBOUNDED PRECEDING))
      WHERE n>? OR bytes_total>?)`).run(MAX_ROWS, MAX_BYTES)
  }

  acknowledge(environment: string, user: number, ticket: number, item: ArkmeTimelineItem): void {
    this.db.exec('SAVEPOINT acknowledge_self_feed')
    try {
      const claimed = this.db.prepare('DELETE FROM self_feed_flights WHERE environment=? AND user_id=? AND ticket=? AND write_uid=?')
        .run(environment, user, ticket, item.itemUid)
      const minVersionRow = this.db.prepare('SELECT version FROM self_feed_min_versions WHERE environment=? AND user_id=? AND uid=?')
        .get(environment, user, item.itemUid) as { version: number } | undefined
      const ackVersion = item.recordVersion ?? item.version ?? 1
      const blockedByMinVersion = minVersionRow !== undefined && ackVersion <= Number(minVersionRow.version)
      if (claimed.changes && !blockedByMinVersion && !this.hiddenLocalSubset(environment, user, [item.itemUid]).size && Number.isSafeInteger(item.sendAtMillis)) {
        const body = JSON.stringify(item)
        const bytes = Buffer.byteLength(body)
        if (bytes <= MAX_ROW_BYTES) {
          // Reads already in flight cannot erase a later accepted write.
          const ackTicket = Number(this.db.prepare('INSERT INTO self_feed_flights(environment,user_id,write_uid) VALUES(?,?,?)')
            .run(environment, user, item.itemUid).lastInsertRowid)
          this.release(environment, user, ackTicket)
          this.db.prepare('INSERT OR IGNORE INTO self_feed_rows(environment,user_id,uid,at,body,bytes,ticket) VALUES(?,?,?,?,?,?,?)')
            .run(environment, user, item.itemUid, item.sendAtMillis, body, bytes, ackTicket)
          this.trimRows()
        }
      }
      this.db.exec('RELEASE acknowledge_self_feed')
    } catch (error) {
      this.db.exec('ROLLBACK TO acknowledge_self_feed; RELEASE acknowledge_self_feed')
      throw error
    }
  }

  hasHead(environment: string, user: number): boolean {
    return !!this.db.prepare(`SELECT 1 FROM self_feed_heads AS head WHERE head.environment=? AND head.user_id=?
      AND (head.first_uid IS NULL OR EXISTS (SELECT 1 FROM self_feed_rows WHERE environment=head.environment AND user_id=head.user_id AND uid=head.first_uid))`)
      .get(environment, user)
  }

  read(environment: string, user: number, before: Boundary | undefined, limit: number): ArkmeTimelineItem[] {
    const rows = this.db.prepare(`SELECT body FROM self_feed_rows WHERE environment=? AND user_id=?
      ${before ? 'AND (at,uid)<(?,?)' : ''} ORDER BY at DESC,uid DESC LIMIT ?`)
      .all(environment, user, ...(before ? [before.sendAtMillis, before.itemUid] : []), Math.max(1, Math.min(101, limit)))
    return rows.map(row => JSON.parse(String(row.body)) as ArkmeTimelineItem)
  }
}
