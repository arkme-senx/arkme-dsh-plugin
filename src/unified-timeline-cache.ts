// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：桌面端本地缓存秒出、未读非阻塞定位与受控预热契约)
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { securePrivateDirectorySync, securePrivateFileSync } from './private-filesystem.js'
import type { ArkmeTimelinePage } from './types.js'
import { ChatMessageSyncStore } from './chat-message-sync-store.js'
import type { ChatSyncCommand } from './chat-message-sync.js'
import { compareUnifiedTimelineEvents, type ArkmeUnifiedTimelineEvent } from './unified-chat-timeline.js'

export const TIMELINE_CACHE_FILE = 'chat-timeline-v2.sqlite3'
export const MAX_CACHED_WINDOWS = 256
export const MAX_TIMELINE_WINDOW_EVENTS = 2000
export const MAX_TIMELINE_WINDOW_BYTES = 4 * 1024 * 1024
const MAX_CACHE_BYTES = 64 * 1024 * 1024
const MAX_SYNC_BYTES = 192 * 1024 * 1024
const MAX_SYNC_OCCUPIED_BYTES = 288 * 1024 * 1024
// Coverage is also stored in entries and its indexes. Payload bytes alone do
// not bound SQLite size. Leave 32 MiB below the 128 MiB file cap for one bounded
// window, its indexes and transaction work; every committed write restores it.
const MAX_OCCUPIED_BYTES = 96 * 1024 * 1024
export interface TimelineCacheCommit { ticket?: number; confirmAccess?: boolean; latest?: boolean; refreshTokens?: string[]; generation?: string; onlyIfMissing?: boolean }
type PageRow = { request: string; metadata: string; ticket: number }

/** Single-writer store. In production every call runs on the dedicated storage worker. */
export class UnifiedTimelineCache {
  private readonly db: DatabaseSync
  private readonly statements = new Map<string, StatementSync>()
  private readonly deferredTouches = new Map<string, { scope: string; request: string }>()
  private readonly messageSync: ChatMessageSyncStore
  constructor(directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    securePrivateDirectorySync(directory)
    const path = join(directory, TIMELINE_CACHE_FILE)
    this.db = new DatabaseSync(path)
    securePrivateFileSync(path)
    this.db.exec(`PRAGMA auto_vacuum=INCREMENTAL;
      PRAGMA journal_mode=WAL;
      PRAGMA max_page_count=131072;
      PRAGMA busy_timeout=1000;
      PRAGMA journal_size_limit=8388608;
      PRAGMA wal_autocheckpoint=256;
      CREATE TABLE IF NOT EXISTS clock (id INTEGER PRIMARY KEY, ticket INTEGER NOT NULL);
      INSERT OR IGNORE INTO clock VALUES (1,0);
      CREATE TABLE IF NOT EXISTS refresh_hints (scope TEXT PRIMARY KEY, ticket INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS scopes (scope TEXT PRIMARY KEY, fence INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS scopes_by_fence ON scopes(fence DESC);
      CREATE TABLE IF NOT EXISTS page_generations (scope TEXT NOT NULL, request TEXT NOT NULL, generation TEXT NOT NULL, PRIMARY KEY(scope,request));
      CREATE INDEX IF NOT EXISTS page_generations_lookup ON page_generations(scope,generation);
      CREATE TABLE IF NOT EXISTS retired_generations (scope TEXT NOT NULL, generation TEXT NOT NULL, ticket INTEGER NOT NULL, PRIMARY KEY(scope,generation));
      CREATE INDEX IF NOT EXISTS retired_generations_ticket ON retired_generations(ticket DESC);
      CREATE TABLE IF NOT EXISTS cache_recovery (id INTEGER PRIMARY KEY, fence INTEGER NOT NULL);
      INSERT OR IGNORE INTO cache_recovery VALUES (1,0);
      CREATE TABLE IF NOT EXISTS pages (scope TEXT NOT NULL, request TEXT NOT NULL, metadata TEXT NOT NULL, touched INTEGER NOT NULL, ticket INTEGER NOT NULL, latest INTEGER NOT NULL, PRIMARY KEY(scope,request));
      CREATE INDEX IF NOT EXISTS pages_recency ON pages(touched);
      CREATE INDEX IF NOT EXISTS pages_scope_latest ON pages(scope,latest,ticket DESC);
      CREATE INDEX IF NOT EXISTS pages_source_key ON pages(json_extract(metadata,'$.source.sourceKey'));
      CREATE TABLE IF NOT EXISTS contents (scope TEXT NOT NULL, event_id TEXT NOT NULL, source TEXT NOT NULL, payload TEXT NOT NULL, version INTEGER NOT NULL, ticket INTEGER NOT NULL, refs INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(scope,event_id));
      CREATE INDEX IF NOT EXISTS contents_orphans ON contents(scope) WHERE refs=0;
      CREATE INDEX IF NOT EXISTS contents_message_record ON contents(scope,json_extract(payload,'$.item.itemUid')) WHERE source='messages';
      CREATE TABLE IF NOT EXISTS entries (scope TEXT NOT NULL, request TEXT NOT NULL, ordinal INTEGER NOT NULL, event_id TEXT NOT NULL, token TEXT NOT NULL, PRIMARY KEY(scope,request,ordinal));
      CREATE INDEX IF NOT EXISTS entries_content ON entries(scope,event_id);
      CREATE INDEX IF NOT EXISTS entries_token ON entries(scope,token);
      CREATE TRIGGER IF NOT EXISTS entry_added AFTER INSERT ON entries BEGIN UPDATE contents SET refs=refs+1 WHERE scope=NEW.scope AND event_id=NEW.event_id; END;
      CREATE TRIGGER IF NOT EXISTS entry_removed AFTER DELETE ON entries BEGIN UPDATE contents SET refs=refs-1 WHERE scope=OLD.scope AND event_id=OLD.event_id; END;
      CREATE TABLE IF NOT EXISTS sources (scope TEXT NOT NULL, source TEXT NOT NULL, status TEXT NOT NULL, ticket INTEGER NOT NULL, retired_ticket INTEGER NOT NULL, PRIMARY KEY(scope,source));
      CREATE TABLE IF NOT EXISTS cache_stats (id INTEGER PRIMARY KEY, bytes INTEGER NOT NULL);
      INSERT OR IGNORE INTO cache_stats VALUES (1,0);
      CREATE TRIGGER IF NOT EXISTS content_added AFTER INSERT ON contents BEGIN UPDATE cache_stats SET bytes=bytes+length(CAST(NEW.payload AS BLOB)) WHERE id=1; END;
      CREATE TRIGGER IF NOT EXISTS content_changed AFTER UPDATE OF payload ON contents WHEN NEW.payload<>OLD.payload BEGIN UPDATE cache_stats SET bytes=bytes+length(CAST(NEW.payload AS BLOB))-length(CAST(OLD.payload AS BLOB)) WHERE id=1; END;
      CREATE TRIGGER IF NOT EXISTS content_removed AFTER DELETE ON contents BEGIN UPDATE cache_stats SET bytes=bytes-length(CAST(OLD.payload AS BLOB)) WHERE id=1; END;
      CREATE TRIGGER IF NOT EXISTS page_added AFTER INSERT ON pages BEGIN UPDATE cache_stats SET bytes=bytes+length(CAST(NEW.metadata AS BLOB)) WHERE id=1; END;
      CREATE TRIGGER IF NOT EXISTS page_removed AFTER DELETE ON pages BEGIN UPDATE cache_stats SET bytes=bytes-length(CAST(OLD.metadata AS BLOB)) WHERE id=1; END;
      CREATE TRIGGER IF NOT EXISTS page_generation_removed AFTER DELETE ON pages BEGIN DELETE FROM page_generations WHERE scope=OLD.scope AND request=OLD.request; END;`)
    this.messageSync = new ChatMessageSyncStore(this.db, () => this.reserve(), () => this.enforceSyncBudget())
    // Older caches can already be at the file cap. Reclaim their least-recent
    // windows before the first write; no VACUUM or loss of authority fences.
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const version = Number(this.prepare('PRAGMA user_version').get()!.user_version)
      if (version < 1) {
        // Older stores could leave windows for a removed member or schedule work that cannot run.
        const stale = this.prepare(`SELECT s.scope FROM message_sync_sessions s WHERE s.accessible=0 AND (
          EXISTS(SELECT 1 FROM pages WHERE scope=s.scope) OR EXISTS(SELECT 1 FROM contents WHERE scope=s.scope)
          OR EXISTS(SELECT 1 FROM message_sync_work w WHERE w.account=s.account AND w.uid=s.uid AND w.pending=1))`).all()
        for (const row of stale) this.clearDeniedScope(String(row.scope))
      }
      if (version < 2) {
        this.db.exec(`INSERT OR IGNORE INTO timeline_denied_sources(scope,account,source_key)
          SELECT scope,account,source_key FROM message_sync_sessions WHERE accessible=0;
          PRAGMA user_version=2;`)
      }
      if (version < 3) {
        // Older releases and pre-fix realtime/background sync wrote versionless dynamic profile tokens
        // (arkme-profile-image-*) onto human messages instead of immutable historical avatar snapshots.
        // Evict only affected cached windows and mark only affected synced bodies for clean re-projection.
        const staleCondition = (alias: string) =>
          `${alias}source='messages' AND json_extract(${alias}payload,'$.item.avatarRef') LIKE 'arkme-profile-image-%' AND COALESCE(json_extract(${alias}payload,'$.item.avatarSnapshot'), 0) != 1`
        const stalePages = this.prepare(`SELECT DISTINCT e.scope, e.request
          FROM entries e
          JOIN contents c ON c.scope=e.scope AND c.event_id=e.event_id
          WHERE ${staleCondition('c.')}`).all() as Array<{ scope: string; request: string }>
        for (const row of stalePages) this.remove(String(row.scope), String(row.request))
        this.db.exec(`UPDATE message_sync_work
          SET stored_revision=-1, stored_version=-1, state='pending', pending=1, done=0, retry_at=0
          WHERE state='available'
            AND scope IN (SELECT scope FROM message_sync_sessions WHERE accessible=1)
            AND EXISTS (
              SELECT 1 FROM contents c
              WHERE c.scope=message_sync_work.scope AND c.event_id=message_sync_work.event_id AND ${staleCondition('c.')}
            );
          DELETE FROM contents WHERE ${staleCondition('')};
          DELETE FROM contents WHERE refs=0 AND NOT EXISTS (
            SELECT 1 FROM message_sync_work w WHERE w.scope=contents.scope AND w.event_id=contents.event_id
          );
          PRAGMA user_version=3;`)
      }
      this.trimPhysicalPages(); this.db.exec('COMMIT')
    }
    catch (error) { this.db.exec('ROLLBACK'); this.db.close(); throw error }
  }
  private prepare(sql: string): StatementSync {
    let statement = this.statements.get(sql)
    if (!statement) { statement = this.db.prepare(sql); this.statements.set(sql, statement) }
    return statement
  }
  reserve(): number {
    return Number(this.prepare('UPDATE clock SET ticket=ticket+1 WHERE id=1 RETURNING ticket').get()!.ticket)
  }
  sync(command: ChatSyncCommand): unknown { return this.messageSync.command(command) }
  private syncBytes(): number {
    return Number(this.prepare('SELECT metadata+bodies AS bytes FROM message_sync_stats WHERE id=1').get()!.bytes)
  }
  private enforceSyncBudget(): void {
    // Background work never evicts a foreground reading window. Keep its full
    // original 64 MiB logical / 96 MiB physical allowance available.
    if (this.syncBytes() > MAX_SYNC_BYTES) throw new Error('message-sync-capacity')
    const occupied = (Number(this.prepare('PRAGMA page_count').get()!.page_count) - Number(this.prepare('PRAGMA freelist_count').get()!.freelist_count))
      * Number(this.prepare('PRAGMA page_size').get()!.page_size)
    if (occupied > MAX_SYNC_OCCUPIED_BYTES) throw new Error('message-sync-capacity')
  }
  read(scope: string, request: string, anchorId?: string, latest = false): ArkmeTimelinePage | undefined {
    if (this.messageSync.isRecheckPending(scope)) return undefined
    // An anchor selects an actual covered window; never fabricate coverage by concatenating disjoint pages.
    const row = (anchorId
      ? this.prepare('SELECT p.request,p.metadata,p.ticket FROM entries e JOIN pages p ON p.scope=e.scope AND p.request=e.request WHERE e.scope=? AND e.event_id=? ORDER BY p.ticket DESC LIMIT 1').get(scope, anchorId)
        // Compatibility identities scan canonical contents once, never once per window.
        ?? this.prepare("SELECT p.request,p.metadata,p.ticket FROM entries e JOIN pages p ON p.scope=e.scope AND p.request=e.request WHERE e.scope=? AND e.event_id IN (SELECT event_id FROM contents WHERE scope=? AND (json_extract(payload,'$.item.timelineItemKey')=? OR json_extract(payload,'$.item.itemUid')=? OR json_extract(payload,'$.item.momentId')=?)) ORDER BY p.ticket DESC LIMIT 1").get(scope, scope, anchorId, anchorId, anchorId)
      : latest ? this.prepare('SELECT request,metadata,ticket FROM pages WHERE scope=? AND latest=1 ORDER BY ticket DESC LIMIT 1').get(scope)
        : this.prepare('SELECT request,metadata,ticket FROM pages WHERE scope=? AND request=?').get(scope, request)) as PageRow | undefined
    if (!row) return undefined
    const page = JSON.parse(row.metadata) as ArkmeTimelinePage
    if (page.unified?.protocolVersion !== 2) return undefined
    const rows = this.prepare('SELECT c.payload,e.token FROM entries e JOIN contents c ON c.scope=e.scope AND c.event_id=e.event_id WHERE e.scope=? AND e.request=? ORDER BY e.ordinal LIMIT 2000').all(scope, row.request) as unknown as Array<{ payload: string; token: string }>
    // Coverage belongs to the window reference, while the body is shared.
    page.unified.events = rows.map(row => ({ ...JSON.parse(row.payload), ...(row.token ? { windowToken: row.token } : {}) }) as ArkmeUnifiedTimelineEvent)
    const pendingSources = new Set<ArkmeUnifiedTimelineEvent['source']>()
    // Old projections discarded the failure reason. Revalidate them without replaying their placeholder bodies.
    page.unified.events = page.unified.events.filter(event => {
      if (event.contentStatus !== 'unavailable') return true
      if (event.kind === 'notice' && event.retryable) { pendingSources.add(event.source); return true }
      const text = event.kind === 'message' ? event.item.textContent : event.kind === 'notice' ? event.text : undefined
      if (text === '内容暂时不可用' || text === '内容暂不可用') { pendingSources.add(event.source); return false }
      if (event.kind === 'notice' && text === '内容已不可用') event.text = '此消息已无法查看'
      // Migrate old status rows without discarding their access fences or hiding recall notices.
      if (event.kind === 'notice' && ['原消息未找到', '此消息受隐私保护', '关联内容未找到', '关联内容受隐私保护', '此消息已无法查看'].includes(event.text)) event.hidden = true
      return true
    })
    if (pendingSources.size) {
      if (!page.unified.events.length) return undefined
      page.unified.complete = false
      page.unified.sources = page.unified.sources.map(source => pendingSources.has(source.source) ? { ...source, status: 'gap' } : source)
    }
    const retired = new Set((this.prepare("SELECT source FROM sources WHERE scope=? AND status='not_applicable'").all(scope) as unknown as Array<{ source: string }>).map(row => row.source))
    page.unified.events = page.unified.events.filter(event => !retired.has(event.source))
    page.unified.sources = page.unified.sources.map(source => retired.has(source.source) ? { ...source, status: 'not_applicable', itemCount: 0 } : source)
    if (Buffer.byteLength(JSON.stringify(page)) > MAX_TIMELINE_WINDOW_BYTES) throw new Error('Cached window exceeds capacity')
    page.items = page.unified.events.flatMap(event => event.kind === 'message' ? [event.item] : [])
    const fence = Number(this.prepare('SELECT fence FROM scopes WHERE scope=?').get(scope)?.fence ?? 0)
    const refreshTicket = Number(this.prepare('SELECT ticket FROM refresh_hints WHERE scope=?').get(scope)?.ticket ?? 0)
    const generationRow = this.prepare('SELECT generation FROM page_generations WHERE scope=? AND request=?').get(scope, row.request)
    const windowGeneration = typeof generationRow?.generation === 'string' && generationRow.generation ? generationRow.generation : undefined
    page.cache = {
      origin: 'local',
      persistence: 'committed',
      revision: row.ticket,
      stale: pendingSources.size > 0 || Math.max(fence, refreshTicket) > row.ticket,
      ...(windowGeneration ? { windowGeneration } : {}),
    }
    this.noteTouched(scope, row.request)
    return page
  }
  private noteTouched(scope: string, request: string): void {
    const key = `${scope}\0${request}`
    this.deferredTouches.delete(key)
    this.deferredTouches.set(key, { scope, request })
    while (this.deferredTouches.size > MAX_CACHED_WINDOWS) {
      const oldest = this.deferredTouches.keys().next().value
      if (oldest === undefined) break
      this.deferredTouches.delete(oldest)
    }
  }
  private applyDeferredTouches(): Array<{ scope: string; request: string }> {
    if (!this.deferredTouches.size) return []
    const touched = [...this.deferredTouches.values()]
    const update = this.prepare('UPDATE pages SET touched=? WHERE scope=? AND request=?')
    for (const entry of touched) update.run(this.reserve(), entry.scope, entry.request)
    return touched
  }
  readLocal(
    scope: string,
    request: string,
    anchorId?: string,
    latest = false,
    syncQuery?: import('./timeline-cache-port.js').TimelineReadLocalSyncQuery,
  ): import('./timeline-cache-port.js').TimelineReadLocalResult {
    const cached = this.read(scope, request, anchorId, latest)
    if (!syncQuery) return { ...(cached ? { cached } : {}) }
    const retiredMessages = cached?.unified?.sources.some(source => source.source === 'messages' && source.status === 'not_applicable')
    if (syncQuery.bookmarkRevision !== undefined && (!cached?.unified?.events.length || cached.cache?.revision !== syncQuery.bookmarkRevision || retiredMessages)) {
      return { ...(cached ? { cached } : {}) }
    }
    const needSync = !cached || (syncQuery.latestLocal === true || syncQuery.bookmarkRevision !== undefined) && !retiredMessages
    if (!needSync) return { ...(cached ? { cached } : {}) }
    const windowRevision = (syncQuery.bookmarkRevision !== undefined || syncQuery.latestLocal === true) && cached?.unified?.events.length
      ? cached.cache?.revision
      : undefined
    try {
      const local = this.messageSync.command({
        action: 'read',
        scope,
        limit: syncQuery.limit,
        ...(syncQuery.anchorId === undefined ? {} : { anchorId: syncQuery.anchorId }),
        ...(syncQuery.before === undefined ? {} : { before: syncQuery.before }),
        ...(syncQuery.displayBefore === undefined ? {} : { displayBefore: syncQuery.displayBefore }),
        ...(windowRevision === undefined ? {} : { excludeWindowRevision: windowRevision }),
      }) as import('./chat-message-sync.js').ChatSyncLocalPage | undefined
      return { ...(cached ? { cached } : {}), ...(local ? { local } : {}) }
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      const syncError = /^message-sync-[a-z-]+$/.test(message) ? message : 'message-sync-read-failed'
      return { ...(cached ? { cached } : {}), syncError }
    }
  }
  batchRefreshHints(items: ReadonlyArray<{ scope?: string; sourceKey?: string }>): void {
    if (!items.length) return
    const ticket = this.reserve()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const lookupBySource = this.prepare("SELECT DISTINCT scope FROM pages WHERE json_extract(metadata,'$.source.sourceKey')=? UNION SELECT scope FROM message_sync_sessions WHERE source_key=?")
      const insertHint = this.prepare('INSERT OR REPLACE INTO refresh_hints VALUES (?,?)')
      const scopes = new Set<string>()
      for (const item of items) {
        if (item.scope) { scopes.add(item.scope); continue }
        if (item.sourceKey) {
          for (const row of lookupBySource.all(item.sourceKey, item.sourceKey)) scopes.add(String(row.scope))
        }
      }
      for (const scope of scopes) insertHint.run(scope, ticket)
      if (scopes.size) {
        this.prepare('DELETE FROM refresh_hints WHERE scope IN (SELECT scope FROM refresh_hints ORDER BY ticket DESC LIMIT -1 OFFSET 1024)').run()
      }
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  write(scope: string, request: string, page: ArkmeTimelinePage, options: TimelineCacheCommit = {}, access?: { restored: boolean }): boolean {
    if (!page.unified || page.unified.events.length > MAX_TIMELINE_WINDOW_EVENTS || page.unified.windowTokens.length > 500) throw new Error('Invalid timeline cache window')
    if (options.refreshTokens?.length) {
      const gaps = new Set(page.unified.sources.filter(source => source.status === 'gap').map(source => source.source))
      if (gaps.size) {
        const events = new Map(page.unified.events.map(event => [event.eventId, event]))
        const select = this.prepare('SELECT event_id,payload FROM contents WHERE scope=? AND event_id IN (SELECT event_id FROM entries WHERE scope=? AND token=?)')
        for (const token of options.refreshTokens) for (const row of select.all(scope, scope, token)) {
          if (events.has(String(row.event_id))) continue
          const event = { ...JSON.parse(String(row.payload)), windowToken: token } as ArkmeUnifiedTimelineEvent
          if (gaps.has(event.source) && !events.has(event.eventId)) events.set(event.eventId, event)
          if (events.size > MAX_TIMELINE_WINDOW_EVENTS) throw new Error('Timeline gap retention exceeds capacity')
        }
        page = { ...page, unified: { ...page.unified, events: [...events.values()].sort(compareUnifiedTimelineEvents),
          windowTokens: [...new Set([...options.refreshTokens, ...page.unified.windowTokens])] } }
      }
    }
    const window = page.unified!
    if (window.windowTokens.length > 500) throw new Error('Timeline gap coverage exceeds capacity')
    const { cache: _cache, ...value } = page
    const metadata = JSON.stringify({ ...value, items: [], unified: { ...window, events: [] } })
    const payloads = window.events.map(event => JSON.stringify(event))
    if (Buffer.byteLength(metadata) + payloads.reduce((n, value) => n + Buffer.byteLength(value), 0) > MAX_TIMELINE_WINDOW_BYTES) throw new Error('Timeline cache window exceeds capacity')
    const ticket = options.ticket ?? this.reserve()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const fence = Math.max(Number(this.prepare('SELECT fence FROM scopes WHERE scope=?').get(scope)?.fence ?? 0),
        Number(this.prepare('SELECT fence FROM cache_recovery WHERE id=1').get()!.fence))
      const existing = Number(this.prepare('SELECT ticket FROM pages WHERE scope=? AND request=?').get(scope, request)?.ticket ?? 0)
      if (options.onlyIfMissing && (existing > 0 || (options.latest && this.prepare('SELECT 1 FROM pages WHERE scope=? AND latest=1 LIMIT 1').get(scope) !== undefined))) {
        this.db.exec('ROLLBACK'); return false
      }
      const retiredGeneration = options.generation !== undefined
        && this.prepare('SELECT 1 FROM retired_generations WHERE scope=? AND generation=?').get(scope, options.generation) !== undefined
      if (ticket < fence || ticket < existing || retiredGeneration) { this.db.exec('ROLLBACK'); return false }
      if (options.confirmAccess) {
        const restored = this.messageSync.confirmAccess(scope, ticket)
        if (access) access.restored = restored
      }
      let removed = false
      for (const source of window.sources) {
        if (source.status === 'gap') continue
        const old = this.prepare('SELECT ticket,retired_ticket,status FROM sources WHERE scope=? AND source=?').get(scope, source.source)
        if (Number(old?.ticket ?? 0) > ticket) continue
        if (source.status === 'not_applicable' && old?.status !== 'not_applicable') {
          if (source.source === 'messages') this.messageSync.invalidate(scope)
          removed = Number(this.prepare('DELETE FROM entries WHERE scope=? AND event_id IN (SELECT event_id FROM contents WHERE scope=? AND source=? AND ticket<=?)').run(scope, scope, source.source, ticket).changes) > 0 || removed
        }
        this.prepare('INSERT OR REPLACE INTO sources VALUES (?,?,?,?,?)').run(scope, source.source, source.status, ticket,
          source.status === 'not_applicable' ? ticket : Number(old?.retired_ticket ?? 0))
      }
      // A completed refresh authoritatively replaces only its covered, ready sources.
      // A missing page or a gap never means deletion.
      if (options.refreshTokens?.length) {
        const incoming = new Set(window.events.map(event => event.eventId))
        const ready = new Set(window.sources.filter(source => source.status !== 'gap').map(source => source.source))
        const select = this.prepare('SELECT DISTINCT c.event_id,c.source,c.ticket FROM entries e JOIN contents c ON c.scope=e.scope AND c.event_id=e.event_id WHERE e.scope=? AND e.token=?')
        const remove = this.prepare('DELETE FROM entries WHERE scope=? AND event_id=?')
        for (const token of options.refreshTokens) for (const row of select.all(scope, token)) {
          if (Number(row.ticket) <= ticket && ready.has(String(row.source) as never) && !incoming.has(String(row.event_id))) {
            removed = Number(remove.run(scope, String(row.event_id)).changes) > 0 || removed
            if (row.source === 'messages') this.messageSync.retire(scope, String(row.event_id))
          }
        }
      }
      // Deleted content can be garbage-collected, but its authority must survive.
      // Reject pre-refresh responses even when they target a different cached page.
      if (removed) this.prepare('INSERT OR REPLACE INTO scopes VALUES (?,?)').run(scope, ticket)
      const stored = this.prepare('SELECT metadata FROM pages WHERE scope=? AND request=?').get(scope, request)
      if (stored?.metadata === metadata) {
        const contents = this.prepare('SELECT c.payload FROM entries e JOIN contents c ON c.scope=e.scope AND c.event_id=e.event_id WHERE e.scope=? AND e.request=? ORDER BY e.ordinal').all(scope, request)
        if (contents.length === payloads.length && contents.every((row, index) => row.payload === payloads[index])) {
          this.prepare('UPDATE contents SET ticket=max(ticket,?) WHERE scope=? AND event_id IN (SELECT event_id FROM entries WHERE scope=? AND request=?)').run(ticket, scope, scope, request)
          const flushed = this.applyDeferredTouches()
          const writeTouched = flushed.length ? this.reserve() : ticket
          this.prepare('UPDATE pages SET ticket=?,touched=?,latest=? WHERE scope=? AND request=?').run(ticket, writeTouched, options.latest ? 1 : 0, scope, request)
          if (options.generation) this.prepare('INSERT OR REPLACE INTO page_generations VALUES (?,?,?)').run(scope, request, options.generation)
          this.collect(scope)
          this.db.exec('COMMIT')
          for (const item of flushed) this.deferredTouches.delete(`${item.scope}\0${item.request}`)
          return true
        }
      }
      const flushed = this.applyDeferredTouches()
      const writeTouched = flushed.length ? this.reserve() : ticket
      this.remove(scope, request)
      this.prepare('INSERT INTO pages VALUES (?,?,?,?,?,?)').run(scope, request, metadata, writeTouched, ticket, options.latest ? 1 : 0)
      if (options.generation) this.prepare('INSERT OR REPLACE INTO page_generations VALUES (?,?,?)').run(scope, request, options.generation)
      const content = this.prepare(`INSERT INTO contents(scope,event_id,source,payload,version,ticket) VALUES (?,?,?,?,?,?) ON CONFLICT(scope,event_id) DO UPDATE SET payload=excluded.payload,version=excluded.version,ticket=max(contents.ticket,excluded.ticket)
        WHERE (excluded.ticket>=contents.ticket OR json_extract(contents.payload,'$.contentStatus')<>'unavailable')
          AND (excluded.version>contents.version OR excluded.ticket>=contents.ticket AND (excluded.version>=contents.version OR excluded.version=0 AND json_extract(excluded.payload,'$.contentStatus')='unavailable'))`)
      const entry = this.prepare('INSERT INTO entries VALUES (?,?,?,?,?)')
      const sourceStates = new Map(this.prepare('SELECT source,retired_ticket,status FROM sources WHERE scope=?').all(scope).map(row => [String(row.source), row]))
      window.events.forEach((event, ordinal) => {
        const retired = sourceStates.get(event.source)
        if (retired?.status === 'not_applicable' || Number(retired?.retired_ticket ?? 0) > ticket) return
        const version = event.kind === 'message' ? event.item.recordVersion ?? event.item.version ?? 0 : 0
        content.run(scope, event.eventId, event.source, payloads[ordinal]!, version, ticket)
        entry.run(scope, request, ordinal, event.eventId, event.windowToken ?? '')
      })
      this.collect(scope)
      const oldest = this.prepare('SELECT scope,request FROM pages ORDER BY touched DESC LIMIT -1 OFFSET 256').all()
      for (const row of oldest) { this.remove(String(row.scope), String(row.request)); this.collect(String(row.scope)) }
      while (Number(this.prepare('SELECT bytes FROM cache_stats WHERE id=1').get()!.bytes) - this.syncBytes() > MAX_CACHE_BYTES) {
        const row = this.prepare('SELECT scope,request FROM pages ORDER BY touched LIMIT 1').get()
        if (!row) throw new Error('message-sync-capacity')
        this.remove(String(row.scope), String(row.request)); this.collect(String(row.scope))
      }
      this.trimPhysicalPages(scope, request)
      this.prepare('DELETE FROM sources WHERE NOT EXISTS (SELECT 1 FROM pages WHERE pages.scope=sources.scope)').run()
      this.pruneScopeFences()
      this.db.exec('COMMIT')
      for (const item of flushed) this.deferredTouches.delete(`${item.scope}\0${item.request}`)
      try { this.db.exec('PRAGMA incremental_vacuum(32)') } catch { /* Maintenance cannot roll back an already committed window. */ }
      return true
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  private pruneScopeFences(): void {
    const oldest = this.prepare(`SELECT fence FROM scopes WHERE scope NOT IN (SELECT scope FROM message_sync_sessions)
      ORDER BY fence DESC LIMIT 1 OFFSET 1024`).get()
    if (!oldest) return
    // Compaction must not remove the only protection against older in-flight
    // reads for a conversation which never had an account-sync manifest row.
    this.prepare('UPDATE cache_recovery SET fence=max(fence,?) WHERE id=1').run(oldest.fence!)
    this.prepare('DELETE FROM scopes WHERE fence<=? AND scope NOT IN (SELECT scope FROM message_sync_sessions)').run(oldest.fence!)
  }
  confirmAccess(scope: string, ticket: number): boolean | 'restored' {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const fence = Math.max(Number(this.prepare('SELECT fence FROM scopes WHERE scope=?').get(scope)?.fence ?? 0),
        Number(this.prepare('SELECT fence FROM cache_recovery WHERE id=1').get()!.fence))
      if (ticket < fence) { this.db.exec('ROLLBACK'); return false }
      const restored = this.messageSync.confirmAccess(scope, ticket)
      this.db.exec('COMMIT'); return restored ? 'restored' : true
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  denyScope(scope: string, ticket?: number, identity?: { account: string; sourceKey: string }): boolean {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (ticket !== undefined && this.messageSync.hasNewerGrant(scope, ticket)) { this.db.exec('ROLLBACK'); return false }
      this.clearDeniedScope(scope, ticket, identity)
      this.pruneScopeFences()
      this.db.exec('COMMIT'); return true
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  private pruneRetiredGenerations(): void {
    const oldest = this.prepare('SELECT ticket FROM retired_generations ORDER BY ticket DESC LIMIT 1 OFFSET 1024').get()
    if (!oldest) return
    this.prepare('UPDATE cache_recovery SET fence=max(fence,?) WHERE id=1').run(oldest.ticket!)
    this.prepare('DELETE FROM retired_generations WHERE ticket<=?').run(oldest.ticket!)
  }
  /**
   * Drops invalidated projection windows and their stale cursors/auxiliary rows while preserving
   * independently synced native message bodies and any other committed window generation in SQLite.
   * When `generation` is provided (including `''` for legacy un-generationed pages), retirement is
   * scoped strictly to that generation and rejects all future/late writes carrying that generation
   * without disturbing newer generations or advancing `scopes.fence`.
   */
  retireWindows(scope: string, ticket?: number, generation?: string): void {
    const requestedFence = ticket ?? this.reserve()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (generation === undefined) {
        this.prepare('INSERT INTO scopes VALUES (?,?) ON CONFLICT(scope) DO UPDATE SET fence=max(scopes.fence,excluded.fence)').run(scope, requestedFence)
        const retired = this.prepare('SELECT request FROM pages WHERE scope=? AND ticket<=?').all(scope, requestedFence)
        for (const row of retired) this.remove(scope, String(row.request))
        this.collect(scope)
        this.prepare('DELETE FROM sources WHERE scope=? AND NOT EXISTS (SELECT 1 FROM pages WHERE pages.scope=sources.scope)').run(scope)
        this.pruneScopeFences()
      } else {
        this.prepare('INSERT INTO retired_generations VALUES (?,?,?) ON CONFLICT(scope,generation) DO UPDATE SET ticket=max(retired_generations.ticket,excluded.ticket)').run(scope, generation, requestedFence)
        const retired = generation === ''
          ? this.prepare("SELECT p.request FROM pages p LEFT JOIN page_generations g ON g.scope=p.scope AND g.request=p.request WHERE p.scope=? AND COALESCE(g.generation,'')=''").all(scope)
          : this.prepare('SELECT request FROM page_generations WHERE scope=? AND generation=?').all(scope, generation)
        for (const row of retired) this.remove(scope, String(row.request))
        this.collect(scope)
        this.prepare('DELETE FROM sources WHERE scope=? AND NOT EXISTS (SELECT 1 FROM pages WHERE pages.scope=sources.scope)').run(scope)
        this.pruneRetiredGenerations()
      }
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  private clearDeniedScope(scope: string, ticket = this.reserve(), identity?: { account: string; sourceKey: string }): void {
    for (const [key, entry] of this.deferredTouches) if (entry.scope === scope) this.deferredTouches.delete(key)
    this.prepare('INSERT INTO scopes VALUES (?,?) ON CONFLICT(scope) DO UPDATE SET fence=max(scopes.fence,excluded.fence)').run(scope, ticket)
    this.prepare('DELETE FROM entries WHERE scope=?').run(scope)
    this.prepare('DELETE FROM pages WHERE scope=?').run(scope)
    this.prepare('DELETE FROM page_generations WHERE scope=?').run(scope)
    this.prepare('DELETE FROM contents WHERE scope=?').run(scope)
    this.prepare('DELETE FROM sources WHERE scope=?').run(scope)
    this.prepare('DELETE FROM refresh_hints WHERE scope=?').run(scope)
    this.prepare('DELETE FROM retired_generations WHERE scope=?').run(scope)
    this.messageSync.denyScope(scope, identity)
  }
  /** Lost revocations discard projections, keeping sync identities for bounded recovery. */
  invalidateAll(): void {
    const ticket = this.reserve()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      // Fence also covers late writes for scopes that had no cached rows yet.
      this.prepare('UPDATE cache_recovery SET fence=? WHERE id=1').run(ticket)
      this.prepare('INSERT OR REPLACE INTO scopes SELECT scope,? FROM contents GROUP BY scope').run(ticket)
      this.prepare('UPDATE scopes SET fence=?').run(ticket)
      this.db.exec(`DELETE FROM entries; DELETE FROM pages; DELETE FROM page_generations; DELETE FROM contents; DELETE FROM retired_generations;
        UPDATE message_sync_work SET pending=1,stored_revision=-1,retry_at=0
        WHERE scope IN (SELECT scope FROM message_sync_sessions WHERE accessible=1);`)
      this.db.exec('COMMIT')
      this.deferredTouches.clear()
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  invalidateSource(sourceKey: string, timelineItemKey?: string, terminal = false, refreshOnly = false): void {
    const rows = this.prepare("SELECT DISTINCT scope FROM pages WHERE json_extract(metadata,'$.source.sourceKey')=? UNION SELECT scope FROM message_sync_sessions WHERE source_key=?").all(sourceKey, sourceKey)
    for (const row of rows) this.invalidate(String(row.scope), timelineItemKey, terminal, refreshOnly)
  }
  invalidate(scope: string, timelineItemKey?: string, terminal = false, refreshOnly = false): void {
    const ticket = this.reserve()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (refreshOnly && !terminal && !timelineItemKey) {
        // A newer arrival makes this snapshot incomplete, not unsafe to publish.
        // Keep freshness durable without rejecting every read during a busy conversation.
        this.prepare('INSERT OR REPLACE INTO refresh_hints VALUES (?,?)').run(scope, ticket)
        this.prepare('DELETE FROM refresh_hints WHERE scope IN (SELECT scope FROM refresh_hints ORDER BY ticket DESC LIMIT -1 OFFSET 1024)').run()
      } else {
        this.prepare('INSERT OR REPLACE INTO scopes VALUES (?,?)').run(scope, ticket)
        this.messageSync.invalidate(scope, timelineItemKey)
      }
      if (terminal && timelineItemKey) {
        // Persist the authority fence even when the new response has not arrived yet.
        const rows = this.prepare("SELECT event_id,payload FROM contents WHERE scope=? AND json_extract(payload,'$.item.timelineItemKey')=?").all(scope, timelineItemKey)
        for (const row of rows) {
          const event = JSON.parse(String(row.payload)) as ArkmeUnifiedTimelineEvent
          const hidden = { eventId: event.eventId, source: event.source, occurredAtMillis: event.occurredAtMillis, orderTie: event.orderTie,
            ...(event.windowToken ? { windowToken: event.windowToken } : {}), contentStatus: 'unavailable', kind: 'notice', text: '此消息已无法查看', hidden: true }
          this.prepare('UPDATE contents SET payload=?,ticket=? WHERE scope=? AND event_id=?').run(JSON.stringify(hidden), ticket, scope, String(row.event_id))
        }
      }
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  private collect(scope: string): void {
    this.prepare('DELETE FROM contents WHERE scope=? AND refs=0 AND NOT EXISTS (SELECT 1 FROM message_sync_work w WHERE w.scope=contents.scope AND w.event_id=contents.event_id)').run(scope)
  }
  private trimPhysicalPages(scope?: string, request?: string): void {
    const size = Number(this.prepare('PRAGMA page_size').get()!.page_size)
    const pages = Number(this.prepare('PRAGMA page_count').get()!.page_count)
    const budget = this.syncBytes() > 0 ? MAX_OCCUPIED_BYTES + MAX_SYNC_OCCUPIED_BYTES : MAX_OCCUPIED_BYTES
    while ((pages - Number(this.prepare('PRAGMA freelist_count').get()!.freelist_count)) * size > budget) {
      const row = scope === undefined
        ? this.prepare('SELECT scope,request FROM pages ORDER BY touched LIMIT 1').get()
        : this.prepare('SELECT scope,request FROM pages WHERE scope<>? OR request<>? ORDER BY touched LIMIT 1').get(scope, request!)
      if (!row) break
      this.remove(String(row.scope), String(row.request))
      this.collect(String(row.scope))
    }
  }
  private remove(scope: string, request: string): void {
    this.deferredTouches.delete(`${scope}\0${request}`)
    this.prepare('DELETE FROM entries WHERE scope=? AND request=?').run(scope, request)
    this.prepare('DELETE FROM pages WHERE scope=? AND request=?').run(scope, request)
    this.prepare('DELETE FROM page_generations WHERE scope=? AND request=?').run(scope, request)
  }
  close(): void {
    if (this.deferredTouches.size) {
      try {
        this.db.exec('BEGIN IMMEDIATE')
        try {
          this.applyDeferredTouches()
          this.db.exec('COMMIT')
          this.deferredTouches.clear()
        } catch { this.db.exec('ROLLBACK') }
      } catch { /* Closing must not fail on optional LRU flush. */ }
    }
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); this.statements.clear(); this.db.close()
  }
}
