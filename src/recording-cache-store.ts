// PARITY_SPEC: docs/feature-parity/recording-fast-load-cache.md (跨端对齐必读：产品红线、持久缓存与横轴秒跳契约)
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { securePrivateDirectorySync, securePrivateFileSync } from './private-filesystem.js'
import type {
  ArkmeRecordingCalendarMonth,
  ArkmeRecordingCachedDaySnapshot,
  ArkmeRecordingDay,
  ArkmeRecordingDayOverview,
  ArkmeRecordingDayPartial,
  ArkmeRecordingOriginSummary,
  ArkmeRecordingSurfaceState,
  ArkmeRecordingWindow,
  ArkmeRecordingWorkbenchItem,
} from './types.js'

const CACHE_SCHEMA_VERSION = 2
const MAX_DAYS_PER_ACCOUNT = 60
const MAX_BYTES_PER_ACCOUNT = 96 * 1024 * 1024
const MAX_TOTAL_BYTES = 104 * 1024 * 1024
const MAX_DAY_BYTES = 16 * 1024 * 1024
const MAX_CALENDAR_MONTHS_PER_ACCOUNT = 24
const MAX_SURFACE_STATE_BYTES = 64 * 1024
const MAX_SURFACE_DAY_VIEWS = 60

export type RecordingCachedTimeRange = [startAtMillis: number, endAtMillis: number]

export interface CachedRecordingSeekResult {
  viewRef: string
  retainedSnapshot?: true
  items: ArkmeRecordingWorkbenchItem[]
  focusItemId?: string
  startOffset: number
  endOffset: number
  totalItems: number
  hasMoreBefore: boolean
  hasMoreAfter: boolean
  complete: boolean
  range?: RecordingCachedTimeRange
}

export interface CachedOverviewFingerprint {
  viewRef: string
  rawSnapshotId: string
  overviewHash: string
  overview: ArkmeRecordingDayOverview
}

export function recordingDayCacheKey(dateStamp: number, window?: ArkmeRecordingWindow): string {
  if (!window) return `local:${String(Math.trunc(dateStamp))}`
  return `zoned:${String(Math.trunc(dateStamp))}:${String(window.dateStamp)}:${String(window.endStamp)}:${window.timeZone}:${window.date}`
}

export function recordingCalendarCacheKey(fromStamp: number, toStamp: number, timeZone?: string): string {
  return `${String(Math.trunc(fromStamp))}:${String(Math.trunc(toStamp))}:${timeZone ?? 'local'}`
}

export function mergeRecordingTimeRanges(
  existing: readonly RecordingCachedTimeRange[],
  incoming: RecordingCachedTimeRange,
): RecordingCachedTimeRange[] {
  const [start, end] = incoming
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return [...existing]
  const all: RecordingCachedTimeRange[] = [...existing, [start, end] as RecordingCachedTimeRange]
  all.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: RecordingCachedTimeRange[] = []
  for (const [s, e] of all) {
    const last = merged.at(-1)
    if (last && s <= last[1] + 1_000) last[1] = Math.max(last[1], e)
    else merged.push([s, e])
  }
  return merged
}

function parseTimeRanges(raw: string | null | undefined): RecordingCachedTimeRange[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (entry): entry is RecordingCachedTimeRange =>
        Array.isArray(entry) && entry.length === 2
        && Number.isSafeInteger(entry[0]) && Number.isSafeInteger(entry[1]) && entry[1] >= entry[0],
    )
  } catch {
    return []
  }
}

function validScope(environment: string, userId: number): boolean {
  return (environment === 'test' || environment === 'prod') && Number.isSafeInteger(userId) && userId > 0
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

function isCompleteItemText(item: ArkmeRecordingWorkbenchItem): boolean {
  return item.textStartOffset === 0 && item.textEndOffset === item.textTotalLength
}

/**
 * Merges an incoming transcript item with an existing cached item under the
 * same snapshot viewRef:
 *  - concatenates sequential split-utterance slices (textStartOffset === existing.textEndOffset);
 *  - never truncates a more-complete cached slice back to a page-1 prefix slice;
 *  - preserves enriched canonical speaker/itemRef metadata over un-enriched overview fallback items.
 */
function mergeCachedWorkbenchItem(
  existing: ArkmeRecordingWorkbenchItem | undefined,
  incoming: ArkmeRecordingWorkbenchItem,
): ArkmeRecordingWorkbenchItem {
  if (!existing) return incoming
  // Only un-enriched playable fallback items (itemRef === '') defer metadata to an existing canonical item.
  // Fresh canonical / non-playable SWR updates must refresh speakerLabel, speakerKey, isBackground, etc.
  const preserveCanonicalMeta = incoming.itemRef === '' && incoming.playable === true && existing.itemRef !== ''
  const metaBase = preserveCanonicalMeta ? existing : incoming

  if (existing.textTotalLength === incoming.textTotalLength) {
    // Contiguous forward slice continuation of a multi-page split utterance.
    if (existing.textStartOffset === 0
      && existing.textEndOffset === incoming.textStartOffset
      && incoming.textEndOffset > existing.textEndOffset) {
      return {
        ...metaBase,
        text: existing.text + incoming.text,
        textStartOffset: 0,
        textEndOffset: incoming.textEndOffset,
        textTotalLength: incoming.textTotalLength,
      }
    }
    // Existing cached item already holds a wider or equal slice (e.g. page-1 SWR refresh
    // over a merged split sentence, or un-enriched overview fallback over an enriched item).
    if (existing.textStartOffset <= incoming.textStartOffset
      && existing.textEndOffset >= incoming.textEndOffset) {
      const existingWider = existing.textStartOffset < incoming.textStartOffset
        || existing.textEndOffset > incoming.textEndOffset
      if (existingWider) {
        return {
          ...metaBase,
          text: existing.text,
          textStartOffset: existing.textStartOffset,
          textEndOffset: existing.textEndOffset,
          textTotalLength: existing.textTotalLength,
        }
      }
      return metaBase
    }
  }
  return incoming
}

function selectWindowBounds(
  total: number,
  limit: number,
  offset: number,
  reverse: boolean,
  focusIndex: number,
  beforeCount: number,
): { start: number; end: number } {
  if (total <= 0 || limit <= 0) return { start: 0, end: 0 }
  if (focusIndex >= 0) {
    const clampedFocus = Math.min(total - 1, focusIndex)
    const before = Math.max(0, Math.min(limit - 1, beforeCount > 0 ? beforeCount : Math.min(20, Math.floor(limit / 3))))
    let start = Math.max(0, clampedFocus - before)
    const end = Math.min(total, start + limit)
    if (end - start < limit && start > 0) start = Math.max(0, end - limit)
    return { start, end }
  }
  if (reverse) {
    const end = Math.min(Math.max(0, offset), total)
    const start = Math.max(0, end - limit)
    return { start, end }
  }
  const start = Math.min(Math.max(0, offset), total)
  const end = Math.min(total, start + limit)
  return { start, end }
}

/**
 * Durable, account/environment/timezone-isolated SQLite cache for the desktop
 * Recordings module. Stores only projected display DTOs (no audio bytes,
 * credentials, or raw tokens). Failures degrade transparently to network reads.
 */
function extractDayKeyDateStamp(dayKey: string): string | undefined {
  if (dayKey.startsWith('local:')) {
    const stamp = dayKey.slice('local:'.length)
    return stamp !== '' ? stamp : undefined
  }
  if (dayKey.startsWith('zoned:')) {
    const rest = dayKey.slice('zoned:'.length)
    const sep = rest.indexOf(':')
    const stamp = sep > 0 ? rest.slice(0, sep) : ''
    return stamp !== '' ? stamp : undefined
  }
  return undefined
}

export class RecordingCacheStore {
  private db: DatabaseSync | undefined
  private disabled = false
  private readonly dbPath: string
  private readonly accountGenerations = new Map<string, number>()
  private readonly dateGenerations = new Map<string, number>()
  private readonly dayGenerations = new Map<string, number>()
  private readonly dayPartNextSeq = new Map<string, number>()
  private readonly dayPartCommittedSeq = new Map<string, number>()

  private accountGenerationKey(environment: string, userId: number): string {
    return `${environment}:${String(userId)}`
  }

  private dayGenerationKey(environment: string, userId: number, dayKey: string): string {
    return `${environment}:${String(userId)}:${dayKey}`
  }

  getDayGeneration(environment: string, userId: number, dayKey: string): number {
    const accountKey = this.accountGenerationKey(environment, userId)
    const dateStamp = extractDayKeyDateStamp(dayKey)
    return (this.accountGenerations.get(accountKey) ?? 0)
      + (dateStamp !== undefined ? (this.dateGenerations.get(`${accountKey}:${dateStamp}`) ?? 0) : 0)
      + (this.dayGenerations.get(this.dayGenerationKey(environment, userId, dayKey)) ?? 0)
  }

  beginDayPartRead(environment: string, userId: number, dayKey: string): number {
    const key = this.dayGenerationKey(environment, userId, dayKey)
    const next = (this.dayPartNextSeq.get(key) ?? 0) + 1
    this.dayPartNextSeq.set(key, next)
    return next
  }

  private advanceDayPartSeq(environment: string, userId: number, dayKey: string): void {
    const key = this.dayGenerationKey(environment, userId, dayKey)
    const next = Math.max(this.dayPartNextSeq.get(key) ?? 0, this.dayPartCommittedSeq.get(key) ?? 0) + 1
    this.dayPartNextSeq.set(key, next)
    this.dayPartCommittedSeq.set(key, next)
  }

  private bumpDayGeneration(environment: string, userId: number, dayKey: string): number {
    const key = this.dayGenerationKey(environment, userId, dayKey)
    const next = (this.dayGenerations.get(key) ?? 0) + 1
    this.dayGenerations.set(key, next)
    return next
  }

  constructor(
    directory: string,
    private readonly limits: {
      maxDaysPerAccount: number
      maxBytesPerAccount: number
      maxDayBytes: number
      maxCalendarMonthsPerAccount: number
      maxTotalBytes?: number
    } = {
      maxDaysPerAccount: MAX_DAYS_PER_ACCOUNT,
      maxBytesPerAccount: MAX_BYTES_PER_ACCOUNT,
      maxDayBytes: MAX_DAY_BYTES,
      maxCalendarMonthsPerAccount: MAX_CALENDAR_MONTHS_PER_ACCOUNT,
      maxTotalBytes: MAX_TOTAL_BYTES,
    },
  ) {
    const dir = join(directory, 'recordings')
    this.dbPath = join(dir, 'recording-cache-v1.sqlite3')
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      securePrivateDirectorySync(dir)
      const db = new DatabaseSync(this.dbPath)
      db.exec(`
        PRAGMA busy_timeout = 3000;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA max_page_count = 32768;
        CREATE TABLE IF NOT EXISTS recording_calendar_months (
          environment TEXT NOT NULL,
          user_id INTEGER NOT NULL,
          month_key TEXT NOT NULL,
          payload TEXT NOT NULL,
          bytes INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          accessed_at INTEGER NOT NULL,
          PRIMARY KEY (environment, user_id, month_key)
        );
        CREATE TABLE IF NOT EXISTS recording_day_snapshots (
          environment TEXT NOT NULL,
          user_id INTEGER NOT NULL,
          day_key TEXT NOT NULL,
          date_stamp INTEGER NOT NULL,
          view_ref TEXT NOT NULL,
          raw_snapshot_id TEXT NOT NULL DEFAULT '',
          overview_hash TEXT NOT NULL DEFAULT '',
          day_json TEXT NOT NULL,
          overview_json TEXT,
          cached_ranges_json TEXT NOT NULL DEFAULT '[]',
          prefix_next_cursor TEXT NOT NULL DEFAULT '',
          items_complete INTEGER NOT NULL DEFAULT 0,
          bytes INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL,
          accessed_at INTEGER NOT NULL,
          PRIMARY KEY (environment, user_id, day_key)
        );
        CREATE INDEX IF NOT EXISTS idx_rec_day_snap_date
          ON recording_day_snapshots(environment, user_id, date_stamp);
        CREATE INDEX IF NOT EXISTS idx_rec_day_snap_lru
          ON recording_day_snapshots(environment, user_id, accessed_at ASC);
        CREATE TABLE IF NOT EXISTS recording_day_items (
          environment TEXT NOT NULL,
          user_id INTEGER NOT NULL,
          day_key TEXT NOT NULL,
          item_id TEXT NOT NULL,
          start_at_ms INTEGER NOT NULL,
          end_at_ms INTEGER NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          in_prefix INTEGER NOT NULL DEFAULT 0,
          text_complete INTEGER NOT NULL DEFAULT 1,
          item_json TEXT NOT NULL,
          bytes INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (environment, user_id, day_key, item_id)
        );
        CREATE INDEX IF NOT EXISTS idx_rec_day_items_time
          ON recording_day_items(environment, user_id, day_key, start_at_ms ASC, sort_order ASC, item_id ASC);
        CREATE TABLE IF NOT EXISTS recording_surface_state (
          environment TEXT NOT NULL,
          user_id INTEGER NOT NULL,
          state_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (environment, user_id)
        );
      `)
      try { db.exec("ALTER TABLE recording_day_snapshots ADD COLUMN prefix_next_cursor TEXT NOT NULL DEFAULT ''") } catch { /* already exists */ }
      try {
        db.exec('CREATE INDEX IF NOT EXISTS idx_rec_day_snap_global_lru ON recording_day_snapshots(accessed_at ASC);')
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (/SQLITE_FULL|database or disk is full/i.test(message)) {
          try {
            this.evictGlobalLocked(db)
            db.exec('CREATE INDEX IF NOT EXISTS idx_rec_day_snap_global_lru ON recording_day_snapshots(accessed_at ASC);')
          } catch { /* optional index must never disable cache on a full legacy database */ }
        }
      }
      try { db.exec("ALTER TABLE recording_day_snapshots ADD COLUMN overview_hash TEXT NOT NULL DEFAULT ''") } catch { /* already exists */ }
      try { db.exec('ALTER TABLE recording_day_items ADD COLUMN in_prefix INTEGER NOT NULL DEFAULT 0') } catch { /* already exists */ }
      try { db.exec('ALTER TABLE recording_day_items ADD COLUMN text_complete INTEGER NOT NULL DEFAULT 1') } catch { /* already exists */ }
      const versionRow = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined
      const schemaVersion = Number(versionRow?.user_version ?? 0)
      if (schemaVersion < CACHE_SCHEMA_VERSION) {
        // v2 introduces recording origin catalog/item projections (origins, originKey, originFileName).
        // Reset derived day/item caches once on upgrade while preserving user surface state and calendar.
        db.exec(`
          BEGIN IMMEDIATE;
          DELETE FROM recording_day_items;
          DELETE FROM recording_day_snapshots;
          PRAGMA user_version = ${String(CACHE_SCHEMA_VERSION)};
          COMMIT;
        `)
      }
      try { securePrivateFileSync(this.dbPath) } catch { /* ignore chmod errors on special filesystems */ }
      this.db = db
    } catch {
      this.disabled = true
    }
  }

  private database(): DatabaseSync | undefined {
    return this.disabled ? undefined : this.db
  }

  dispose(): void {
    const db = this.db
    this.db = undefined
    if (!db) return
    try {
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);') } catch { /* best-effort checkpoint */ }
      db.close()
    } catch { /* ignore shutdown errors */ }
  }

  readCalendar(environment: string, userId: number, monthKey: string): ArkmeRecordingCalendarMonth | null {
    const db = this.database()
    if (!db || !validScope(environment, userId) || !monthKey) return null
    try {
      const row = db.prepare(
        'SELECT payload FROM recording_calendar_months WHERE environment=? AND user_id=? AND month_key=?',
      ).get(environment, userId, monthKey) as { payload?: string } | undefined
      if (!row?.payload) return null
      db.prepare(
        'UPDATE recording_calendar_months SET accessed_at=? WHERE environment=? AND user_id=? AND month_key=?',
      ).run(Date.now(), environment, userId, monthKey)
      return JSON.parse(row.payload) as ArkmeRecordingCalendarMonth
    } catch {
      return null
    }
  }

  writeCalendar(environment: string, userId: number, monthKey: string, month: ArkmeRecordingCalendarMonth): void {
    const db = this.database()
    if (!db || !validScope(environment, userId) || !monthKey) return
    try {
      const payload = JSON.stringify(month)
      const bytes = byteLength(payload)
      if (bytes > 512 * 1024) return
      const now = Date.now()
      db.prepare(`
        INSERT INTO recording_calendar_months(environment, user_id, month_key, payload, bytes, updated_at, accessed_at)
        VALUES(?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(environment, user_id, month_key) DO UPDATE SET
          payload=excluded.payload, bytes=excluded.bytes, updated_at=excluded.updated_at, accessed_at=excluded.accessed_at
      `).run(environment, userId, monthKey, payload, bytes, now, now)
      db.prepare(`
        DELETE FROM recording_calendar_months
        WHERE environment=? AND user_id=? AND month_key IN (
          SELECT month_key FROM recording_calendar_months
          WHERE environment=? AND user_id=?
          ORDER BY accessed_at DESC LIMIT -1 OFFSET ?
        )
      `).run(environment, userId, environment, userId, this.limits.maxCalendarMonthsPerAccount)
    } catch { /* optional cache */ }
  }

  invalidateCalendar(environment: string, userId: number): void {
    const db = this.database()
    if (!db || !validScope(environment, userId)) return
    try {
      db.prepare('DELETE FROM recording_calendar_months WHERE environment=? AND user_id=?').run(environment, userId)
    } catch { /* optional cache */ }
  }

  readDay(
    environment: string,
    userId: number,
    dayKey: string,
    initialLimit = 120,
  ): ArkmeRecordingCachedDaySnapshot | null {
    const db = this.database()
    if (!db || !validScope(environment, userId) || !dayKey) return null
    try {
      const snap = db.prepare(`
        SELECT day_json, overview_json, prefix_next_cursor, items_complete, updated_at
        FROM recording_day_snapshots
        WHERE environment=? AND user_id=? AND day_key=?
      `).get(environment, userId, dayKey) as {
        day_json?: string
        overview_json?: string | null
        prefix_next_cursor?: string
        items_complete?: number
        updated_at?: number
      } | undefined
      if (!snap?.day_json) return null
      db.prepare(
        'UPDATE recording_day_snapshots SET accessed_at=? WHERE environment=? AND user_id=? AND day_key=?',
      ).run(Date.now(), environment, userId, dayKey)

      const countRow = db.prepare(
        'SELECT COUNT(*) AS count FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=?',
      ).get(environment, userId, dayKey) as { count?: number } | undefined
      const totalCachedItems = Number(countRow?.count ?? 0)

      let day: ArkmeRecordingDay | undefined
      try {
        const parsedDay = JSON.parse(snap.day_json) as Partial<ArkmeRecordingDay>
        if (parsedDay && typeof parsedDay.dateStamp === 'number' && parsedDay.transcript) {
          const itemsComplete = snap.items_complete === 1
          const maxHydrate = Math.max(2000, Math.min(5000, initialLimit))
          let items: ArkmeRecordingWorkbenchItem[] = []
          let nextCursor = snap.prefix_next_cursor ?? parsedDay.transcript.nextCursor ?? ''
          if (itemsComplete && totalCachedItems <= maxHydrate) {
            const itemRows = db.prepare(`
              SELECT item_json FROM recording_day_items
              WHERE environment=? AND user_id=? AND day_key=?
              ORDER BY start_at_ms ASC, sort_order ASC, item_id ASC
            `).all(environment, userId, dayKey) as Array<{ item_json: string }>
            items = itemRows.map(row => JSON.parse(row.item_json) as ArkmeRecordingWorkbenchItem)
            nextCursor = ''
          } else {
            // Only hydrate the contiguous prefix from start of day so random seek
            // windows later in the day never merge across an uncached gap.
            const prefixRows = db.prepare(`
              SELECT item_json FROM recording_day_items
              WHERE environment=? AND user_id=? AND day_key=? AND in_prefix=1
              ORDER BY start_at_ms ASC, sort_order ASC, item_id ASC
            `).all(environment, userId, dayKey) as Array<{ item_json: string }>
            items = prefixRows.map(row => JSON.parse(row.item_json) as ArkmeRecordingWorkbenchItem)
          }
          if (!itemsComplete && items.length === 0 && nextCursor === '' && totalCachedItems > 0) {
            // Non-prefix seek windows alone must not hydrate a fabricated empty day transcript.
            day = undefined
          } else {
            day = {
              dateStamp: parsedDay.dateStamp,
              totalDurationMillis: parsedDay.totalDurationMillis ?? parsedDay.transcript.totalDurationMillis ?? 0,
              ...(parsedDay.coverage ? { coverage: parsedDay.coverage } : {}),
              ...(parsedDay.metrics ? { metrics: parsedDay.metrics } : {}),
              summary: parsedDay.summary ?? { state: 'empty', message: '', items: [] },
              timeline: parsedDay.timeline ?? { state: 'empty', message: '', items: [] },
              transcript: {
                ...parsedDay.transcript,
                items,
                state: items.length > 0 ? 'ready' : parsedDay.transcript.state,
                nextCursor,
              },
            }
          }
        }
      } catch {
        day = undefined
      }

      let overview: ArkmeRecordingDayOverview | undefined
      if (snap.overview_json) {
        try {
          overview = JSON.parse(snap.overview_json) as ArkmeRecordingDayOverview
        } catch {
          overview = undefined
        }
      }
      if (!day && !overview) return null
      return {
        ...(day ? { day } : {}),
        ...(overview ? { overview } : {}),
        itemsComplete: snap.items_complete === 1,
        totalCachedItems,
        cachedAtMillis: Number(snap.updated_at ?? 0),
      }
    } catch {
      return null
    }
  }

  readOverviewFingerprint(environment: string, userId: number, dayKey: string): CachedOverviewFingerprint | null {
    const db = this.database()
    if (!db || !validScope(environment, userId) || !dayKey) return null
    try {
      const row = db.prepare(`
        SELECT view_ref, raw_snapshot_id, overview_hash, overview_json
        FROM recording_day_snapshots
        WHERE environment=? AND user_id=? AND day_key=?
      `).get(environment, userId, dayKey) as {
        view_ref?: string
        raw_snapshot_id?: string
        overview_hash?: string
        overview_json?: string | null
      } | undefined
      if (!row?.view_ref || !row.raw_snapshot_id || !row.overview_json) return null
      return {
        viewRef: row.view_ref,
        rawSnapshotId: row.raw_snapshot_id,
        overviewHash: row.overview_hash ?? '',
        overview: JSON.parse(row.overview_json) as ArkmeRecordingDayOverview,
      }
    } catch {
      return null
    }
  }

  seekDayItems(
    environment: string,
    userId: number,
    dayKey: string,
    targetAtMillis: number,
    beforeCount = 20,
    limit = 80,
  ): CachedRecordingSeekResult | null {
    const db = this.database()
    if (!db || !validScope(environment, userId) || !dayKey || !Number.isSafeInteger(targetAtMillis)) return null
    try {
      const snap = db.prepare(`
        SELECT view_ref, day_json, cached_ranges_json, items_complete
        FROM recording_day_snapshots
        WHERE environment=? AND user_id=? AND day_key=?
      `).get(environment, userId, dayKey) as {
        view_ref?: string
        day_json?: string
        cached_ranges_json?: string
        items_complete?: number
      } | undefined
      if (!snap?.view_ref) return null
      const complete = snap.items_complete === 1
      const ranges = parseTimeRanges(snap.cached_ranges_json)
      const rangeCovers = ranges.some(([s, e]) => targetAtMillis >= s && targetAtMillis <= e)
      if (!complete && !rangeCovers) return null

      let containing: RecordingCachedTimeRange | undefined
      if (!complete) {
        containing = ranges.find(([s, e]) => targetAtMillis >= s && targetAtMillis <= e)
        if (!containing) return null
      }
      const rangeClause = containing ? ' AND start_at_ms <= ? AND end_at_ms >= ?' : ''
      const scopeParams: Array<string | number> = containing
        ? [environment, userId, dayKey, containing[1], containing[0]]
        : [environment, userId, dayKey]
      // Locate focus index using indexed numeric columns only, then LIMIT/OFFSET JSON parsing
      // to the returned window so large days never block the Host event loop.
      const countRow = db.prepare(`
        SELECT COUNT(*) AS total FROM recording_day_items
        WHERE environment=? AND user_id=? AND day_key=?${rangeClause}
      `).get(...scopeParams) as { total?: number } | undefined
      const totalItems = Number(countRow?.total ?? 0)
      if (totalItems === 0) return null

      // Locate the first item with end_at_ms > targetAtMillis under the exact full
      // ordering key (start_at_ms, sort_order, item_id) so overlapping segments stay exact.
      const focusKey = db.prepare(`
        SELECT start_at_ms, sort_order, item_id FROM recording_day_items
        WHERE environment=? AND user_id=? AND day_key=?${rangeClause} AND end_at_ms > ?
        ORDER BY start_at_ms ASC, sort_order ASC, item_id ASC
        LIMIT 1
      `).get(...scopeParams, targetAtMillis) as {
        start_at_ms?: number
        sort_order?: number
        item_id?: string
      } | undefined
      let focusIdx: number
      if (focusKey?.start_at_ms !== undefined && focusKey.sort_order !== undefined && focusKey.item_id !== undefined) {
        const beforeRow = db.prepare(`
          SELECT COUNT(*) AS before_count FROM recording_day_items
          WHERE environment=? AND user_id=? AND day_key=?${rangeClause}
            AND (
              start_at_ms < ?
              OR (start_at_ms = ? AND sort_order < ?)
              OR (start_at_ms = ? AND sort_order = ? AND item_id < ?)
            )
        `).get(
          ...scopeParams,
          focusKey.start_at_ms,
          focusKey.start_at_ms, focusKey.sort_order,
          focusKey.start_at_ms, focusKey.sort_order, focusKey.item_id,
        ) as { before_count?: number } | undefined
        focusIdx = Math.min(totalItems - 1, Number(beforeRow?.before_count ?? 0))
      } else {
        focusIdx = totalItems - 1
      }
      const { start, end } = selectWindowBounds(totalItems, limit, 0, false, focusIdx, beforeCount)
      const windowRows = db.prepare(`
        SELECT item_json FROM recording_day_items
        WHERE environment=? AND user_id=? AND day_key=?${rangeClause}
        ORDER BY start_at_ms ASC, sort_order ASC, item_id ASC
        LIMIT ? OFFSET ?
      `).all(...scopeParams, Math.max(0, end - start), start) as Array<{ item_json: string }>
      const slice = windowRows.map(row => JSON.parse(row.item_json) as ArkmeRecordingWorkbenchItem)
      const focusItem = slice[focusIdx - start]
      let retainedSnapshot: true | undefined
      try {
        const parsedDay = JSON.parse(snap.day_json ?? '{}') as Partial<ArkmeRecordingDay> & { retainedSnapshot?: unknown }
        if (parsedDay.transcript?.retainedSnapshot === true || parsedDay.retainedSnapshot === true) retainedSnapshot = true
      } catch { /* ignore */ }
      db.prepare(
        'UPDATE recording_day_snapshots SET accessed_at=? WHERE environment=? AND user_id=? AND day_key=?',
      ).run(Date.now(), environment, userId, dayKey)
      return {
        viewRef: snap.view_ref,
        ...(retainedSnapshot ? { retainedSnapshot } : {}),
        items: slice,
        ...(focusItem ? { focusItemId: focusItem.itemId } : {}),
        startOffset: start,
        endOffset: end,
        totalItems,
        hasMoreBefore: start > 0 || !complete,
        hasMoreAfter: end < totalItems || !complete,
        complete,
        ...(!complete && containing ? { range: containing } : {}),
      }
    } catch {
      return null
    }
  }

  pageDayItems(
    environment: string,
    userId: number,
    dayKey: string,
    expectedViewRef: string,
    offset: number,
    limit: number,
    reverse: boolean,
    range?: RecordingCachedTimeRange,
  ): CachedRecordingSeekResult | null {
    const db = this.database()
    if (!db || !validScope(environment, userId) || !dayKey) return null
    try {
      const snap = db.prepare(`
        SELECT view_ref, day_json, cached_ranges_json, items_complete
        FROM recording_day_snapshots
        WHERE environment=? AND user_id=? AND day_key=?
      `).get(environment, userId, dayKey) as {
        view_ref?: string
        day_json?: string
        cached_ranges_json?: string
        items_complete?: number
      } | undefined
      if (!snap?.view_ref || snap.view_ref !== expectedViewRef) return null
      const complete = snap.items_complete === 1
      if (!complete) {
        if (!range || !Number.isSafeInteger(range[0]) || !Number.isSafeInteger(range[1]) || range[1] < range[0]) {
          return null
        }
        const ranges = parseTimeRanges(snap.cached_ranges_json)
        if (!ranges.some(([s, e]) => s <= range[0] && e >= range[1])) return null
      }
      const rangeClause = !complete && range ? ' AND start_at_ms <= ? AND end_at_ms >= ?' : ''
      const scopeParams: Array<string | number> = !complete && range
        ? [environment, userId, dayKey, range[1], range[0]]
        : [environment, userId, dayKey]
      const countRow = db.prepare(`
        SELECT COUNT(*) AS total FROM recording_day_items
        WHERE environment=? AND user_id=? AND day_key=?${rangeClause}
      `).get(...scopeParams) as { total?: number } | undefined
      const totalItems = Number(countRow?.total ?? 0)
      const { start, end } = selectWindowBounds(totalItems, limit, offset, reverse, -1, 0)
      const windowRows = end > start ? db.prepare(`
        SELECT item_json FROM recording_day_items
        WHERE environment=? AND user_id=? AND day_key=?${rangeClause}
        ORDER BY start_at_ms ASC, sort_order ASC, item_id ASC
        LIMIT ? OFFSET ?
      `).all(...scopeParams, end - start, start) as Array<{ item_json: string }> : []
      const items = windowRows.map(row => JSON.parse(row.item_json) as ArkmeRecordingWorkbenchItem)
      let retainedSnapshot: true | undefined
      try {
        const parsedDay = JSON.parse(snap.day_json ?? '{}') as Partial<ArkmeRecordingDay> & { retainedSnapshot?: unknown }
        if (parsedDay.transcript?.retainedSnapshot === true || parsedDay.retainedSnapshot === true) retainedSnapshot = true
      } catch { /* ignore */ }
      return {
        viewRef: snap.view_ref,
        ...(retainedSnapshot ? { retainedSnapshot } : {}),
        items,
        startOffset: start,
        endOffset: end,
        totalItems,
        hasMoreBefore: start > 0 || !complete,
        hasMoreAfter: end < totalItems || !complete,
        complete,
        ...(!complete && range ? { range } : {}),
      }
    } catch {
      return null
    }
  }

  writeDayPart(
    environment: string,
    userId: number,
    dayKey: string,
    dateStamp: number,
    part: ArkmeRecordingDayPartial,
    options?: { itemsComplete?: boolean; range?: RecordingCachedTimeRange; requestSeq?: number },
  ): void {
    const db = this.database()
    if (!db || !validScope(environment, userId) || !dayKey || !Number.isSafeInteger(dateStamp)) return
    try {
      const now = Date.now()
      db.exec('BEGIN IMMEDIATE')
      try {
        const seqKey = this.dayGenerationKey(environment, userId, dayKey)
        const existing = db.prepare(`
          SELECT view_ref, raw_snapshot_id, overview_hash, day_json, overview_json, cached_ranges_json, prefix_next_cursor, items_complete
          FROM recording_day_snapshots
          WHERE environment=? AND user_id=? AND day_key=?
        `).get(environment, userId, dayKey) as {
          view_ref?: string
          raw_snapshot_id?: string
          overview_hash?: string
          day_json?: string
          overview_json?: string | null
          cached_ranges_json?: string
          prefix_next_cursor?: string
          items_complete?: number
        } | undefined

        const prevDay = existing?.day_json ? JSON.parse(existing.day_json) as Partial<ArkmeRecordingDay> : {}
        const incomingTranscript = part.transcript
        const viewRefChanged = !!(incomingTranscript?.viewRef && existing?.view_ref && incomingTranscript.viewRef !== existing.view_ref)
        const prevPresentationRef = prevDay.transcript?.presentationRef ?? ''
        const incomingPresentationRef = incomingTranscript?.presentationRef ?? ''
        // Speaker identity / provisional->formal resolution or soundSource updates can advance
        // presentationRef (identity_hash) while keeping the transcript snapshot viewRef unchanged.
        // Invalidate cached day items & overview so deep seek windows never serve stale provisional speakers.
        const presentationRefChanged = !viewRefChanged
          && Boolean(incomingPresentationRef && prevPresentationRef && incomingPresentationRef !== prevPresentationRef)
        const snapshotInvalidated = viewRefChanged || presentationRefChanged
        if (incomingTranscript !== undefined && options?.requestSeq !== undefined) {
          const committedSeq = this.dayPartCommittedSeq.get(seqKey) ?? 0
          if (options.requestSeq < committedSeq) {
            db.exec('ROLLBACK')
            return
          }
        }
        const nextViewRef = incomingTranscript?.viewRef || existing?.view_ref || ''
        let ranges = snapshotInvalidated ? [] : parseTimeRanges(existing?.cached_ranges_json)
        let itemsComplete = snapshotInvalidated ? 0 : (existing?.items_complete ?? 0)
        const overviewJson = snapshotInvalidated ? null : (existing?.overview_json ?? null)
        const rawSnapshotId = snapshotInvalidated ? '' : (existing?.raw_snapshot_id ?? '')
        const overviewHash = snapshotInvalidated ? '' : (existing?.overview_hash ?? '')

        if (snapshotInvalidated) {
          db.prepare('DELETE FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=?').run(environment, userId, dayKey)
        }
        if (snapshotInvalidated || (!existing?.view_ref && nextViewRef !== '')) {
          this.bumpDayGeneration(environment, userId, dayKey)
        }
        const existingPrefixRow = snapshotInvalidated ? { count: 0 } : db.prepare(
          'SELECT COUNT(*) AS count FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=? AND in_prefix=1',
        ).get(environment, userId, dayKey) as { count?: number } | undefined
        const existingPrefixCount = Number(existingPrefixRow?.count ?? 0)
        let prefixNextCursor = snapshotInvalidated ? '' : (existing?.prefix_next_cursor ?? '')
        if (incomingTranscript) {
          if (snapshotInvalidated || existingPrefixCount === 0 || (existingPrefixCount < incomingTranscript.items.length && itemsComplete !== 1)) {
            prefixNextCursor = incomingTranscript.nextCursor
          }
        }

        const nextDayShell: Partial<ArkmeRecordingDay> = {
          ...prevDay,
          dateStamp: part.dateStamp ?? prevDay.dateStamp ?? dateStamp,
          totalDurationMillis: part.totalDurationMillis ?? prevDay.totalDurationMillis ?? incomingTranscript?.totalDurationMillis ?? 0,
          ...(part.coverage ? { coverage: part.coverage } : {}),
          ...(part.metrics ? { metrics: part.metrics } : {}),
          ...(part.summary ? { summary: part.summary } : {}),
          ...(part.timeline ? { timeline: part.timeline } : {}),
          ...(incomingTranscript ? {
            transcript: {
              ...incomingTranscript,
              items: [],
            },
          } : {}),
        }

        if (incomingTranscript && incomingTranscript.items.length > 0) {
          const selectExisting = db.prepare(
            'SELECT item_json FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=? AND item_id=?',
          )
          const upsert = db.prepare(`
            INSERT INTO recording_day_items(environment, user_id, day_key, item_id, start_at_ms, end_at_ms, sort_order, in_prefix, text_complete, item_json, bytes)
            VALUES(?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
            ON CONFLICT(environment, user_id, day_key, item_id) DO UPDATE SET
              start_at_ms=excluded.start_at_ms, end_at_ms=excluded.end_at_ms,
              sort_order=excluded.sort_order, in_prefix=1, text_complete=excluded.text_complete,
              item_json=excluded.item_json, bytes=excluded.bytes
          `)
          let minStart = Infinity
          let maxEnd = -Infinity
          for (let idx = 0; idx < incomingTranscript.items.length; idx++) {
            const incomingItem = incomingTranscript.items[idx]!
            const existingRow = viewRefChanged ? undefined : selectExisting.get(environment, userId, dayKey, incomingItem.itemId) as { item_json?: string } | undefined
            const existingItem = existingRow?.item_json ? JSON.parse(existingRow.item_json) as ArkmeRecordingWorkbenchItem : undefined
            const item = mergeCachedWorkbenchItem(existingItem, incomingItem)
            const itemJson = JSON.stringify(item)
            const itemBytes = byteLength(itemJson)
            if (itemBytes > 512 * 1024) continue
            upsert.run(environment, userId, dayKey, item.itemId, item.startAtMillis, item.endAtMillis, idx, isCompleteItemText(item) ? 1 : 0, itemJson, itemBytes)
            if (item.startAtMillis < minStart) minStart = item.startAtMillis
            if (item.endAtMillis > maxEnd) maxEnd = item.endAtMillis
          }
          if (options?.range) ranges = mergeRecordingTimeRanges(ranges, options.range)
          else if (minStart <= maxEnd) ranges = mergeRecordingTimeRanges(ranges, [minStart, maxEnd])
        } else if (options?.range) {
          ranges = mergeRecordingTimeRanges(ranges, options.range)
        }

        if (options?.itemsComplete === true || (incomingTranscript && incomingTranscript.nextCursor === '' && incomingTranscript.state !== 'error' && incomingTranscript.state !== 'processing')) {
          const incompleteRow = db.prepare(
            'SELECT 1 FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=? AND text_complete=0 LIMIT 1',
          ).get(environment, userId, dayKey)
          if (!incompleteRow) {
            itemsComplete = 1
            prefixNextCursor = ''
          }
        }

        const dayJson = JSON.stringify(nextDayShell)
        const rangesJson = JSON.stringify(ranges)
        const itemsSizeRow = db.prepare(
          'SELECT COALESCE(SUM(bytes), 0) AS total FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=?',
        ).get(environment, userId, dayKey) as { total?: number } | undefined
        const totalBytes = byteLength(dayJson) + byteLength(overviewJson ?? '') + byteLength(rangesJson) + Number(itemsSizeRow?.total ?? 0)

        if (totalBytes > this.limits.maxDayBytes) {
          db.prepare('DELETE FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=?').run(environment, userId, dayKey)
          db.prepare('DELETE FROM recording_day_snapshots WHERE environment=? AND user_id=? AND day_key=?').run(environment, userId, dayKey)
          this.bumpDayGeneration(environment, userId, dayKey)
          db.exec('COMMIT')
          if (incomingTranscript) {
            if (options?.requestSeq !== undefined) {
              if (options.requestSeq > (this.dayPartCommittedSeq.get(seqKey) ?? 0)) {
                this.dayPartCommittedSeq.set(seqKey, options.requestSeq)
              }
            } else {
              this.advanceDayPartSeq(environment, userId, dayKey)
            }
          }
          return
        }

        db.prepare(`
          INSERT INTO recording_day_snapshots(
            environment, user_id, day_key, date_stamp, view_ref, raw_snapshot_id, overview_hash,
            day_json, overview_json, cached_ranges_json, prefix_next_cursor, items_complete, bytes, updated_at, accessed_at
          ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(environment, user_id, day_key) DO UPDATE SET
            date_stamp=excluded.date_stamp,
            view_ref=excluded.view_ref,
            raw_snapshot_id=excluded.raw_snapshot_id,
            overview_hash=excluded.overview_hash,
            day_json=excluded.day_json,
            overview_json=excluded.overview_json,
            cached_ranges_json=excluded.cached_ranges_json,
            prefix_next_cursor=excluded.prefix_next_cursor,
            items_complete=excluded.items_complete,
            bytes=excluded.bytes,
            updated_at=excluded.updated_at,
            accessed_at=excluded.accessed_at
        `).run(
          environment, userId, dayKey, dateStamp, nextViewRef, rawSnapshotId, overviewHash,
          dayJson, overviewJson, rangesJson, prefixNextCursor, itemsComplete, totalBytes, now, now,
        )
        this.evictLocked(db, environment, userId)
        db.exec('COMMIT')
        if (incomingTranscript) {
          if (options?.requestSeq !== undefined) {
            if (options.requestSeq > (this.dayPartCommittedSeq.get(seqKey) ?? 0)) {
              this.dayPartCommittedSeq.set(seqKey, options.requestSeq)
            }
          } else {
            this.advanceDayPartSeq(environment, userId, dayKey)
          }
        }
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      }
    } catch { /* optional durable cache */ }
  }

  writeDayOverview(
    environment: string,
    userId: number,
    dayKey: string,
    dateStamp: number,
    viewRef: string,
    overview: ArkmeRecordingDayOverview,
    rawSnapshotId = '',
    overviewHash = '',
    options?: { degraded?: boolean; expectedGeneration?: number },
  ): void {
    const db = this.database()
    if (!db || !validScope(environment, userId) || !dayKey || !viewRef) return
    try {
      const now = Date.now()
      const overviewJson = JSON.stringify(overview)
      if (byteLength(overviewJson) > this.limits.maxDayBytes / 2) return
      db.exec('BEGIN IMMEDIATE')
      try {
        if (options?.expectedGeneration !== undefined
          && this.getDayGeneration(environment, userId, dayKey) > options.expectedGeneration) {
          db.exec('COMMIT')
          return
        }
        const existing = db.prepare(`
          SELECT view_ref, raw_snapshot_id, overview_hash, day_json, cached_ranges_json, prefix_next_cursor, items_complete
          FROM recording_day_snapshots
          WHERE environment=? AND user_id=? AND day_key=?
        `).get(environment, userId, dayKey) as {
          view_ref?: string
          raw_snapshot_id?: string
          overview_hash?: string
          day_json?: string
          cached_ranges_json?: string
          prefix_next_cursor?: string
          items_complete?: number
        } | undefined
        const viewRefChanged = !!(existing?.view_ref && existing.view_ref !== viewRef)
        // Never let a late degraded overview (e.g. concurrent metadata timeout) downgrade an
        // already-complete verified overview for the same viewRef or retain stale fingerprints.
        if (options?.degraded && !viewRefChanged && existing && (existing.raw_snapshot_id || existing.overview_hash)) {
          db.exec('COMMIT')
          return
        }
        if (viewRefChanged) {
          db.prepare('DELETE FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=?').run(environment, userId, dayKey)
        }
        const dayJson = existing?.day_json && !viewRefChanged ? existing.day_json : JSON.stringify({ dateStamp })
        const rangesJson = existing?.cached_ranges_json && !viewRefChanged ? existing.cached_ranges_json : '[]'
        const prefixNextCursor = viewRefChanged ? '' : (existing?.prefix_next_cursor ?? '')
        const itemsComplete = viewRefChanged ? 0 : (existing?.items_complete ?? 0)
        const nextRawSnapshotId = options?.degraded
          ? ''
          : (rawSnapshotId || (viewRefChanged ? '' : (existing?.raw_snapshot_id ?? '')))
        const nextOverviewHash = options?.degraded
          ? ''
          : (overviewHash || (viewRefChanged ? '' : (existing?.overview_hash ?? '')))
        const itemsSizeRow = db.prepare(
          'SELECT COALESCE(SUM(bytes), 0) AS total FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=?',
        ).get(environment, userId, dayKey) as { total?: number } | undefined
        const totalBytes = byteLength(dayJson) + byteLength(overviewJson) + byteLength(rangesJson) + Number(itemsSizeRow?.total ?? 0)
        if (totalBytes > this.limits.maxDayBytes) {
          db.exec('COMMIT')
          return
        }
        db.prepare(`
          INSERT INTO recording_day_snapshots(
            environment, user_id, day_key, date_stamp, view_ref, raw_snapshot_id, overview_hash,
            day_json, overview_json, cached_ranges_json, prefix_next_cursor, items_complete, bytes, updated_at, accessed_at
          ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(environment, user_id, day_key) DO UPDATE SET
            date_stamp=excluded.date_stamp,
            view_ref=excluded.view_ref,
            raw_snapshot_id=excluded.raw_snapshot_id,
            overview_hash=excluded.overview_hash,
            day_json=excluded.day_json,
            overview_json=excluded.overview_json,
            cached_ranges_json=excluded.cached_ranges_json,
            prefix_next_cursor=excluded.prefix_next_cursor,
            items_complete=excluded.items_complete,
            bytes=excluded.bytes,
            updated_at=excluded.updated_at,
            accessed_at=excluded.accessed_at
        `).run(
          environment, userId, dayKey, dateStamp, viewRef, nextRawSnapshotId, nextOverviewHash,
          dayJson, overviewJson, rangesJson, prefixNextCursor, itemsComplete, totalBytes, now, now,
        )
        this.evictLocked(db, environment, userId)
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      }
    } catch { /* optional durable cache */ }
  }

  writeDayItemsWindow(
    environment: string,
    userId: number,
    dayKey: string,
    dateStamp: number,
    viewRef: string,
    items: readonly ArkmeRecordingWorkbenchItem[],
    options?: {
      range?: RecordingCachedTimeRange
      complete?: boolean
      retainedSnapshot?: true
      extendPrefix?: { fromCursor: string; nextCursor: string }
      origins?: readonly ArkmeRecordingOriginSummary[]
      expectedGeneration?: number
      requestSeq?: number
    },
  ): void {
    const db = this.database()
    if (!db || !validScope(environment, userId) || !dayKey || !viewRef) return
    try {
      const now = Date.now()
      db.exec('BEGIN IMMEDIATE')
      try {
        // Supplemental seek/continuation writes must never roll back a newer authoritative day snapshot
        // or resurrect stale provisional speaker rows invalidated after the read began.
        if (options?.expectedGeneration !== undefined
          && this.getDayGeneration(environment, userId, dayKey) > options.expectedGeneration) {
          db.exec('COMMIT')
          return
        }
        const seqKey = this.dayGenerationKey(environment, userId, dayKey)
        const existing = db.prepare(`
          SELECT view_ref, raw_snapshot_id, overview_hash, day_json, overview_json, cached_ranges_json, prefix_next_cursor, items_complete
          FROM recording_day_snapshots
          WHERE environment=? AND user_id=? AND day_key=?
        `).get(environment, userId, dayKey) as {
          view_ref?: string
          raw_snapshot_id?: string
          overview_hash?: string
          day_json?: string
          overview_json?: string | null
          cached_ranges_json?: string
          prefix_next_cursor?: string
          items_complete?: number
        } | undefined
        const viewRefChanged = !!(existing?.view_ref && existing.view_ref !== viewRef)
        const initializesSnapshot = !existing?.view_ref
        if (options?.requestSeq !== undefined && (viewRefChanged || initializesSnapshot)) {
          const committedSeq = this.dayPartCommittedSeq.get(seqKey) ?? 0
          if (options.requestSeq < committedSeq) {
            db.exec('ROLLBACK')
            return
          }
        }
        if (viewRefChanged) {
          db.prepare('DELETE FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=?').run(environment, userId, dayKey)
        }
        if (viewRefChanged || initializesSnapshot) {
          this.bumpDayGeneration(environment, userId, dayKey)
        }
        let ranges = viewRefChanged ? [] : parseTimeRanges(existing?.cached_ranges_json)
        let itemsComplete = viewRefChanged ? 0 : (existing?.items_complete ?? 0)
        let prefixNextCursor = viewRefChanged ? '' : (existing?.prefix_next_cursor ?? '')
        const extendsPrefix = !viewRefChanged && options?.extendPrefix !== undefined
          && options.extendPrefix.fromCursor !== '' && prefixNextCursor === options.extendPrefix.fromCursor
        const inPrefixFlag = extendsPrefix || options?.complete === true ? 1 : 0
        if (extendsPrefix && options?.extendPrefix) {
          prefixNextCursor = options.extendPrefix.nextCursor
          if (prefixNextCursor === '') itemsComplete = 1
        }
        const overviewJson = viewRefChanged ? null : (existing?.overview_json ?? null)
        const rawSnapshotId = viewRefChanged ? '' : (existing?.raw_snapshot_id ?? '')
        const overviewHash = viewRefChanged ? '' : (existing?.overview_hash ?? '')
        const incomingOrigins = options?.origins && options.origins.length > 0 ? options.origins : undefined
        let dayJson: string
        if (existing?.day_json && !viewRefChanged) {
          if (incomingOrigins || options?.retainedSnapshot) {
            try {
              const prevDay = JSON.parse(existing.day_json) as Partial<ArkmeRecordingDay> & { retainedSnapshot?: unknown }
              if (prevDay.transcript) {
                if (incomingOrigins && !(prevDay.transcript.origins && prevDay.transcript.origins.length > 0)) {
                  dayJson = JSON.stringify({ ...prevDay, transcript: { ...prevDay.transcript, origins: incomingOrigins } })
                } else {
                  dayJson = existing.day_json
                }
              } else if (options?.retainedSnapshot && options?.complete === true) {
                // Only synthesize a transcript shell when complete=true (e.g. legacy overview fallback
                // following writeDayOverview); partial non-prefix seek writes must not fabricate an empty prefix.
                dayJson = JSON.stringify({
                  ...prevDay,
                  retainedSnapshot: true,
                  dateStamp: prevDay.dateStamp ?? dateStamp,
                  transcript: {
                    dateStamp, transcriptSource: 'system', viewRef, retainedSnapshot: true, nextCursor: '', state: 'ready', message: '', items: [], totalDurationMillis: 0, processingCount: 0,
                    ...(incomingOrigins ? { origins: incomingOrigins } : {}),
                  },
                })
              } else if (options?.retainedSnapshot && prevDay.retainedSnapshot !== true) {
                dayJson = JSON.stringify({ ...prevDay, retainedSnapshot: true })
              } else {
                dayJson = existing.day_json
              }
            } catch {
              dayJson = existing.day_json
            }
          } else {
            dayJson = existing.day_json
          }
        } else {
          dayJson = JSON.stringify({
            dateStamp,
            ...(options?.retainedSnapshot ? { retainedSnapshot: true } : {}),
            ...(options?.retainedSnapshot && options?.complete === true ? {
              transcript: {
                dateStamp, transcriptSource: 'system', viewRef, retainedSnapshot: true, nextCursor: '', state: 'ready', message: '', items: [], totalDurationMillis: 0, processingCount: 0,
                ...(incomingOrigins ? { origins: incomingOrigins } : {}),
              },
            } : {}),
          })
        }

        const existingMaxSortRow = viewRefChanged ? { maxSort: -1 } : db.prepare(
          'SELECT COALESCE(MAX(sort_order), -1) AS maxSort FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=?',
        ).get(environment, userId, dayKey) as { maxSort?: number } | undefined
        const baseSortOrder = extendsPrefix ? Number(existingMaxSortRow?.maxSort ?? -1) + 1 : 0
        const selectExisting = db.prepare(
          'SELECT item_json FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=? AND item_id=?',
        )
        const upsert = db.prepare(`
          INSERT INTO recording_day_items(environment, user_id, day_key, item_id, start_at_ms, end_at_ms, sort_order, in_prefix, text_complete, item_json, bytes)
          VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(environment, user_id, day_key, item_id) DO UPDATE SET
            start_at_ms=excluded.start_at_ms, end_at_ms=excluded.end_at_ms,
            sort_order=recording_day_items.sort_order, in_prefix=MAX(recording_day_items.in_prefix, excluded.in_prefix),
            text_complete=excluded.text_complete,
            item_json=excluded.item_json, bytes=excluded.bytes
        `)
        let minStart = Infinity
        let maxEnd = -Infinity
        for (let idx = 0; idx < items.length; idx++) {
          const incomingItem = items[idx]!
          const existingRow = viewRefChanged ? undefined : selectExisting.get(environment, userId, dayKey, incomingItem.itemId) as { item_json?: string } | undefined
          const existingItem = existingRow?.item_json ? JSON.parse(existingRow.item_json) as ArkmeRecordingWorkbenchItem : undefined
          const item = mergeCachedWorkbenchItem(existingItem, incomingItem)
          const itemJson = JSON.stringify(item)
          const itemBytes = byteLength(itemJson)
          if (itemBytes > 512 * 1024) continue
          upsert.run(environment, userId, dayKey, item.itemId, item.startAtMillis, item.endAtMillis, baseSortOrder + idx, inPrefixFlag, isCompleteItemText(item) ? 1 : 0, itemJson, itemBytes)
          if (item.startAtMillis < minStart) minStart = item.startAtMillis
          if (item.endAtMillis > maxEnd) maxEnd = item.endAtMillis
        }
        if (options?.range) ranges = mergeRecordingTimeRanges(ranges, options.range)
        else if (minStart <= maxEnd) ranges = mergeRecordingTimeRanges(ranges, [minStart, maxEnd])
        const wantsComplete = options?.complete === true || (extendsPrefix && prefixNextCursor === '')
        if (wantsComplete) {
          const incompleteRow = db.prepare(
            'SELECT 1 FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=? AND text_complete=0 LIMIT 1',
          ).get(environment, userId, dayKey)
          if (!incompleteRow) {
            itemsComplete = 1
            prefixNextCursor = ''
          } else {
            itemsComplete = 0
          }
        }

        const rangesJson = JSON.stringify(ranges)
        const itemsSizeRow = db.prepare(
          'SELECT COALESCE(SUM(bytes), 0) AS total FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=?',
        ).get(environment, userId, dayKey) as { total?: number } | undefined
        const totalBytes = byteLength(dayJson) + byteLength(overviewJson ?? '') + byteLength(rangesJson) + Number(itemsSizeRow?.total ?? 0)
        if (totalBytes > this.limits.maxDayBytes) {
          db.exec('ROLLBACK')
          return
        }
        db.prepare(`
          INSERT INTO recording_day_snapshots(
            environment, user_id, day_key, date_stamp, view_ref, raw_snapshot_id, overview_hash,
            day_json, overview_json, cached_ranges_json, prefix_next_cursor, items_complete, bytes, updated_at, accessed_at
          ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(environment, user_id, day_key) DO UPDATE SET
            date_stamp=excluded.date_stamp,
            view_ref=excluded.view_ref,
            raw_snapshot_id=excluded.raw_snapshot_id,
            overview_hash=excluded.overview_hash,
            day_json=excluded.day_json,
            overview_json=excluded.overview_json,
            cached_ranges_json=excluded.cached_ranges_json,
            prefix_next_cursor=excluded.prefix_next_cursor,
            items_complete=excluded.items_complete,
            bytes=excluded.bytes,
            updated_at=excluded.updated_at,
            accessed_at=excluded.accessed_at
        `).run(
          environment, userId, dayKey, dateStamp, viewRef, rawSnapshotId, overviewHash,
          dayJson, overviewJson, rangesJson, prefixNextCursor, itemsComplete, totalBytes, now, now,
        )
        this.evictLocked(db, environment, userId)
        db.exec('COMMIT')
        if (viewRefChanged || initializesSnapshot) {
          if (options?.requestSeq !== undefined) {
            if (options.requestSeq > (this.dayPartCommittedSeq.get(seqKey) ?? 0)) {
              this.dayPartCommittedSeq.set(seqKey, options.requestSeq)
            }
          } else if (viewRefChanged) {
            this.advanceDayPartSeq(environment, userId, dayKey)
          }
        }
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      }
    } catch { /* optional durable cache */ }
  }

  invalidateDay(environment: string, userId: number, dateStamp: number): void {
    const db = this.database()
    if (!db || !validScope(environment, userId) || !Number.isSafeInteger(dateStamp)) return
    try {
      db.exec('BEGIN IMMEDIATE')
      try {
        const rows = db.prepare(
          'SELECT day_key FROM recording_day_snapshots WHERE environment=? AND user_id=? AND date_stamp=?',
        ).all(environment, userId, dateStamp) as Array<{ day_key: string }>
        const accountKey = this.accountGenerationKey(environment, userId)
        const truncatedStamp = String(Math.trunc(dateStamp))
        const dateKey = `${accountKey}:${truncatedStamp}`
        // O(1) monotonic date-level generation baseline covers cold/unseen/multi-timezone dayKeys
        // that were never inserted into dayGenerations before invalidation.
        this.dateGenerations.set(dateKey, (this.dateGenerations.get(dateKey) ?? 0) + 1)
        const accountPrefix = `${accountKey}:`
        const localKey = `${accountPrefix}local:${truncatedStamp}`
        const zonedPrefix = `${accountPrefix}zoned:${truncatedStamp}:`
        const touchedDayKeys = new Set<string>(rows.map(row => row.day_key))
        for (const key of this.dayPartNextSeq.keys()) {
          if (key === localKey || key.startsWith(zonedPrefix)) {
            touchedDayKeys.add(key.slice(accountPrefix.length))
          }
        }
        for (const dayKey of touchedDayKeys) {
          if (extractDayKeyDateStamp(dayKey) !== truncatedStamp) {
            this.bumpDayGeneration(environment, userId, dayKey)
          }
          this.advanceDayPartSeq(environment, userId, dayKey)
        }
        for (const row of rows) {
          db.prepare('DELETE FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=?').run(environment, userId, row.day_key)
        }
        db.prepare('DELETE FROM recording_day_snapshots WHERE environment=? AND user_id=? AND date_stamp=?').run(environment, userId, dateStamp)
        db.prepare('DELETE FROM recording_calendar_months WHERE environment=? AND user_id=?').run(environment, userId)
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      }
    } catch { /* optional durable cache */ }
  }

  invalidateAccount(environment: string, userId: number): void {
    const db = this.database()
    if (!db || !validScope(environment, userId)) return
    try {
      db.exec('BEGIN IMMEDIATE')
      try {
        const accountKey = this.accountGenerationKey(environment, userId)
        // O(1) monotonic account-level generation baseline covers cold/restarted stores where
        // in-flight reads captured expectedGeneration=0 with an empty dayGenerations map.
        this.accountGenerations.set(accountKey, (this.accountGenerations.get(accountKey) ?? 0) + 1)
        const prefix = `${accountKey}:`
        for (const key of this.dayPartNextSeq.keys()) {
          if (key.startsWith(prefix)) {
            const next = Math.max(this.dayPartNextSeq.get(key) ?? 0, this.dayPartCommittedSeq.get(key) ?? 0) + 1
            this.dayPartNextSeq.set(key, next)
            this.dayPartCommittedSeq.set(key, next)
          }
        }
        db.prepare('DELETE FROM recording_day_items WHERE environment=? AND user_id=?').run(environment, userId)
        db.prepare('DELETE FROM recording_day_snapshots WHERE environment=? AND user_id=?').run(environment, userId)
        db.prepare('DELETE FROM recording_calendar_months WHERE environment=? AND user_id=?').run(environment, userId)
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      }
    } catch { /* optional durable cache */ }
  }

  readSurfaceState(environment: string, userId: number): ArkmeRecordingSurfaceState | null {
    const db = this.database()
    if (!db || !validScope(environment, userId)) return null
    try {
      const row = db.prepare(
        'SELECT state_json FROM recording_surface_state WHERE environment=? AND user_id=?',
      ).get(environment, userId) as { state_json?: string } | undefined
      if (!row?.state_json) return null
      const parsed = JSON.parse(row.state_json) as ArkmeRecordingSurfaceState
      if (!parsed || !Number.isSafeInteger(parsed.selectedDateStamp) || !Number.isSafeInteger(parsed.visibleMonthStamp)) return null
      return parsed
    } catch {
      return null
    }
  }

  writeSurfaceState(environment: string, userId: number, state: ArkmeRecordingSurfaceState): void {
    const db = this.database()
    if (!db || !validScope(environment, userId)) return
    try {
      if (!Number.isSafeInteger(state.selectedDateStamp) || !Number.isSafeInteger(state.visibleMonthStamp)) return
      const entries = Object.entries(state.dayViews ?? {}).slice(-MAX_SURFACE_DAY_VIEWS)
      const bounded: ArkmeRecordingSurfaceState = {
        selectedDateStamp: state.selectedDateStamp,
        selectedDateCivilKey: String(state.selectedDateCivilKey ?? '').slice(0, 32),
        visibleMonthStamp: state.visibleMonthStamp,
        ...(state.timeZone ? { timeZone: String(state.timeZone).slice(0, 80) } : {}),
        ...(entries.length > 0 ? { dayViews: Object.fromEntries(entries) } : {}),
        updatedAtMillis: Number.isSafeInteger(state.updatedAtMillis) ? state.updatedAtMillis : Date.now(),
      }
      const stateJson = JSON.stringify(bounded)
      if (byteLength(stateJson) > MAX_SURFACE_STATE_BYTES) return
      db.prepare(`
        INSERT INTO recording_surface_state(environment, user_id, state_json, updated_at)
        VALUES(?, ?, ?, ?)
        ON CONFLICT(environment, user_id) DO UPDATE SET
          state_json=excluded.state_json, updated_at=excluded.updated_at
      `).run(environment, userId, stateJson, Date.now())
    } catch { /* optional durable cache */ }
  }

  private evictLocked(db: DatabaseSync, environment: string, userId: number): void {
    const rows = db.prepare(`
      SELECT day_key, bytes FROM recording_day_snapshots
      WHERE environment=? AND user_id=?
      ORDER BY accessed_at ASC
    `).all(environment, userId) as Array<{ day_key: string; bytes: number }>
    let count = rows.length
    let totalBytes = rows.reduce((sum, row) => sum + Number(row.bytes ?? 0), 0)
    for (const row of rows) {
      if (count <= this.limits.maxDaysPerAccount && totalBytes <= this.limits.maxBytesPerAccount) break
      db.prepare('DELETE FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=?').run(environment, userId, row.day_key)
      db.prepare('DELETE FROM recording_day_snapshots WHERE environment=? AND user_id=? AND day_key=?').run(environment, userId, row.day_key)
      count--
      totalBytes -= Number(row.bytes ?? 0)
    }

    this.evictGlobalLocked(db)
  }

  private evictGlobalLocked(db: DatabaseSync): void {
    // Enforce global byte budget across all accounts and environments so multi-account
    // usage never pushes the database past PRAGMA max_page_count (32768 ~= 128 MiB).
    const maxTotalBytes = this.limits.maxTotalBytes ?? MAX_TOTAL_BYTES
    const calendarBytesRow = db.prepare(
      'SELECT COALESCE(SUM(bytes), 0) AS total FROM recording_calendar_months',
    ).get() as { total?: number } | undefined
    const globalRows = db.prepare(`
      SELECT environment, user_id, day_key, bytes FROM recording_day_snapshots
      ORDER BY accessed_at ASC
    `).all() as Array<{ environment: string; user_id: number; day_key: string; bytes: number }>
    const effectiveMaxDayTotal = Math.max(0, maxTotalBytes - Number(calendarBytesRow?.total ?? 0))
    let globalBytes = globalRows.reduce((sum, row) => sum + Number(row.bytes ?? 0), 0)
    for (const row of globalRows) {
      if (globalBytes <= effectiveMaxDayTotal) break
      db.prepare('DELETE FROM recording_day_items WHERE environment=? AND user_id=? AND day_key=?')
        .run(row.environment, row.user_id, row.day_key)
      db.prepare('DELETE FROM recording_day_snapshots WHERE environment=? AND user_id=? AND day_key=?')
        .run(row.environment, row.user_id, row.day_key)
      globalBytes -= Number(row.bytes ?? 0)
    }
  }
}
