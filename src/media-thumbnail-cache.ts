// PARITY_SPEC: docs/feature-parity/desktop-chat-instant-cache-open.md (跨端对齐必读：桌面端私有可撤销缩略图持久化存储、撤权围栏与跨重启校验契约)
import { createHash, randomUUID } from 'node:crypto'
import { constants, mkdirSync } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { securePrivateDirectorySync, securePrivateFileSync } from './private-filesystem.js'
import type { ArkmeImageMediaType } from './types.js'

export const MEDIA_THUMBNAIL_MAX_BYTES_PER_ITEM = 192 * 1024
export const MEDIA_THUMBNAIL_MAX_BYTES_PER_ACCOUNT = 128 * 1024 * 1024
export const MEDIA_THUMBNAIL_MAX_ITEMS_PER_ACCOUNT = 2_000
export const MEDIA_THUMBNAIL_MAX_BYTES_GLOBAL = 512 * 1024 * 1024
export const MEDIA_THUMBNAIL_MAX_ITEMS_GLOBAL = 4_000
const MAX_PENDING_TOUCHES = 1_000
const MAX_ORPHAN_SCAN_ENTRIES = 500
const PARTIAL_ORPHAN_AGE_MS = 5 * 60_000
const VALID_MEDIA_TYPES = new Set<string>(['image/webp', 'image/jpeg', 'image/png', 'image/gif', 'image/avif'])
const SAFE_FILE_ID_RE = /^[a-f0-9]{64}$/

export interface MediaThumbnailDimensions {
  readonly width: number
  readonly height: number
}

export interface MediaThumbnailEntry {
  readonly data: Uint8Array
  readonly mediaType: ArkmeImageMediaType
  readonly bytes: number
  readonly width: number
  readonly height: number
  readonly etag?: string
}

export interface MediaThumbnailWriteFence {
  readonly environment: string
  readonly userId: number
  readonly accountGeneration: number
  readonly scopeGenerations: ReadonlyMap<string, number>
}

export interface MediaThumbnailStorePort {
  captureFence(environment: string, userId: number, scopeKeys: readonly string[]): MediaThumbnailWriteFence
  isFenceValid(fence: MediaThumbnailWriteFence): boolean
  peekDimensions(environment: string, userId: number, cacheKey: string): MediaThumbnailDimensions | undefined
  read(environment: string, userId: number, cacheKey: string): Promise<MediaThumbnailEntry | undefined>
  write(
    environment: string,
    userId: number,
    cacheKey: string,
    scopeKeys: readonly string[],
    entry: MediaThumbnailEntry,
    fence?: MediaThumbnailWriteFence,
  ): Promise<boolean>
  invalidateScope(environment: string, userId: number, scopeKey: string): void
  invalidateAccount(environment: string, userId: number): void
  flushTouches?(): void
}

function normalizeEnv(environment: string): string {
  const safe = environment.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '')
  return safe === '' ? 'default' : safe.slice(0, 32)
}

function isValidUserId(userId: number): boolean {
  return Number.isSafeInteger(userId) && userId > 0
}

function normalizeKey(value: string): string {
  const trimmed = value.trim()
  if (trimmed === '') return ''
  if (trimmed.length <= 128) return trimmed
  return `h:${createHash('sha256').update(trimmed).digest('hex')}`
}

function normalizeScopes(scopeKeys: readonly string[]): string[] {
  const unique = new Set<string>()
  for (const raw of scopeKeys) {
    const clean = normalizeKey(raw)
    if (clean !== '') unique.add(clean)
  }
  return [...unique].slice(0, 16)
}

function toFileId(environment: string, userId: number, cacheKey: string): string {
  return createHash('sha256').update(`${environment}\0${String(userId)}\0${cacheKey}`).digest('hex')
}

function validEntry(entry: MediaThumbnailEntry): boolean {
  return VALID_MEDIA_TYPES.has(entry.mediaType)
    && entry.bytes > 0
    && entry.bytes <= MEDIA_THUMBNAIL_MAX_BYTES_PER_ITEM
    && entry.data.byteLength === entry.bytes
    && Number.isSafeInteger(entry.width) && entry.width >= 0 && entry.width <= 65_535
    && Number.isSafeInteger(entry.height) && entry.height >= 0 && entry.height <= 65_535
}

class FenceTracker {
  private readonly accountGenerations = new Map<string, number>()
  private readonly scopeGenerations = new Map<string, number>()

  private accountId(environment: string, userId: number): string {
    return `${environment}:${String(userId)}`
  }

  private scopeId(environment: string, userId: number, scopeKey: string): string {
    return `${environment}:${String(userId)}:${scopeKey}`
  }

  capture(environment: string, userId: number, scopeKeys: readonly string[]): MediaThumbnailWriteFence {
    const env = normalizeEnv(environment)
    const acct = this.accountId(env, userId)
    const map = new Map<string, number>()
    for (const scope of normalizeScopes(scopeKeys)) {
      map.set(scope, this.scopeGenerations.get(this.scopeId(env, userId, scope)) ?? 0)
    }
    return {
      environment: env,
      userId,
      accountGeneration: this.accountGenerations.get(acct) ?? 0,
      scopeGenerations: map,
    }
  }

  isValid(fence: MediaThumbnailWriteFence): boolean {
    const acct = this.accountId(fence.environment, fence.userId)
    if ((this.accountGenerations.get(acct) ?? 0) !== fence.accountGeneration) return false
    for (const [scope, generation] of fence.scopeGenerations) {
      if ((this.scopeGenerations.get(this.scopeId(fence.environment, fence.userId, scope)) ?? 0) !== generation) {
        return false
      }
    }
    return true
  }

  bumpScope(environment: string, userId: number, scopeKey: string): void {
    const env = normalizeEnv(environment)
    const clean = normalizeKey(scopeKey)
    if (clean === '') return
    const key = this.scopeId(env, userId, clean)
    this.scopeGenerations.set(key, (this.scopeGenerations.get(key) ?? 0) + 1)
    if (this.scopeGenerations.size > 16_384) {
      // Advance every tracked account generation before compacting scope entries so
      // no in-flight fence captured at default scope generation 0 can ever become valid again.
      const seenAccounts = new Set<string>()
      for (const existingKey of this.scopeGenerations.keys()) {
        const parts = existingKey.split(':')
        if (parts.length >= 2) seenAccounts.add(`${parts[0]!}:${parts[1]!}`)
      }
      for (const acct of seenAccounts) {
        this.accountGenerations.set(acct, (this.accountGenerations.get(acct) ?? 0) + 1)
      }
      this.scopeGenerations.clear()
    }
  }

  bumpAccount(environment: string, userId: number): void {
    const env = normalizeEnv(environment)
    const acct = this.accountId(env, userId)
    this.accountGenerations.set(acct, (this.accountGenerations.get(acct) ?? 0) + 1)
    const prefix = `${acct}:`
    for (const key of this.scopeGenerations.keys()) {
      if (key.startsWith(prefix)) this.scopeGenerations.delete(key)
    }
  }
}

/**
 * Revocable, account-isolated, bounded Host thumbnail cache backed by SQLite index
 * plus atomic 0o600 files in the application private directory.
 *
 * Security invariants:
 * - Read path performs zero synchronous SQLite writes (deferred LRU touches).
 * - Revocation (invalidateScope / invalidateAccount) bumps monotonic fences and
 *   transactionally deletes index rows BEFORE unlinking files on disk.
 * - Any in-flight write started prior to an invalidation is rejected before commit.
 */
export class MediaThumbnailCache implements MediaThumbnailStorePort {
  private readonly root: string
  private readonly fences = new FenceTracker()
  private readonly pendingTouches = new Map<string, { environment: string; userId: number; cacheKey: string; touchedAt: number }>()
  private readonly orphanScannedAccounts = new Set<string>()

  constructor(
    private readonly database: DatabaseSync,
    private readonly transaction: (work: () => void) => void,
    directory: string,
  ) {
    this.root = join(directory, 'media-thumbs-v1')
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    securePrivateDirectorySync(this.root)
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS media_thumbnail_index (
        environment TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        cache_key TEXT NOT NULL,
        file_id TEXT NOT NULL,
        media_type TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        width INTEGER NOT NULL DEFAULT 0,
        height INTEGER NOT NULL DEFAULT 0,
        etag TEXT,
        touched_at INTEGER NOT NULL,
        PRIMARY KEY (environment, user_id, cache_key)
      );
      CREATE INDEX IF NOT EXISTS media_thumbnail_index_account_lru
        ON media_thumbnail_index (environment, user_id, touched_at ASC);
      CREATE INDEX IF NOT EXISTS media_thumbnail_index_global_lru
        ON media_thumbnail_index (touched_at ASC);
      CREATE TABLE IF NOT EXISTS media_thumbnail_scopes (
        environment TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        scope_key TEXT NOT NULL,
        cache_key TEXT NOT NULL,
        PRIMARY KEY (environment, user_id, scope_key, cache_key)
      );
      CREATE INDEX IF NOT EXISTS media_thumbnail_scopes_cache
        ON media_thumbnail_scopes (environment, user_id, cache_key);
    `)
    const columns = this.database.prepare('PRAGMA table_info(media_thumbnail_index)').all() as unknown as Array<{ name: string }>
    if (!columns.some(column => column.name === 'etag')) {
      this.database.exec('ALTER TABLE media_thumbnail_index ADD COLUMN etag TEXT')
    }
  }

  private accountDir(environment: string, userId: number): string {
    return join(this.root, normalizeEnv(environment), String(userId))
  }

  private filePath(environment: string, userId: number, fileId: string): string {
    return join(this.accountDir(environment, userId), `${fileId}.thumb`)
  }

  captureFence(environment: string, userId: number, scopeKeys: readonly string[]): MediaThumbnailWriteFence {
    return this.fences.capture(environment, userId, scopeKeys)
  }

  isFenceValid(fence: MediaThumbnailWriteFence): boolean {
    return this.fences.isValid(fence)
  }

  peekDimensions(environment: string, userId: number, cacheKey: string): MediaThumbnailDimensions | undefined {
    const env = normalizeEnv(environment)
    const key = normalizeKey(cacheKey)
    if (!isValidUserId(userId) || key === '') return undefined
    const row = this.database.prepare(
      'SELECT width, height FROM media_thumbnail_index WHERE environment=? AND user_id=? AND cache_key=?',
    ).get(env, userId, key) as { width: number; height: number } | undefined
    if (row === undefined || row.width <= 0 || row.height <= 0) return undefined
    return { width: row.width, height: row.height }
  }

  async read(environment: string, userId: number, cacheKey: string): Promise<MediaThumbnailEntry | undefined> {
    const env = normalizeEnv(environment)
    const key = normalizeKey(cacheKey)
    if (!isValidUserId(userId) || key === '') return undefined
    const row = this.database.prepare(
      'SELECT file_id, media_type, bytes, width, height, etag FROM media_thumbnail_index WHERE environment=? AND user_id=? AND cache_key=?',
    ).get(env, userId, key) as {
      file_id: string; media_type: string; bytes: number; width: number; height: number; etag: string | null
    } | undefined
    if (row === undefined || !SAFE_FILE_ID_RE.test(row.file_id) || !VALID_MEDIA_TYPES.has(row.media_type)) {
      return undefined
    }
    const path = this.filePath(env, userId, row.file_id)
    try {
      const info = await lstat(path)
      if (!info.isFile() || info.size !== row.bytes || info.size <= 0 || info.size > MEDIA_THUMBNAIL_MAX_BYTES_PER_ITEM) {
        return undefined
      }
      const flags = process.platform === 'win32' ? constants.O_RDONLY : (constants.O_RDONLY | constants.O_NOFOLLOW)
      const handle = await open(path, flags)
      let buffer: Buffer
      try {
        buffer = await handle.readFile()
      } finally {
        await handle.close().catch(() => undefined)
      }
      if (buffer.byteLength !== row.bytes) return undefined
      // Re-verify row still exists after async file read (guards concurrent revocation!).
      const stillPresent = this.database.prepare(
        'SELECT file_id FROM media_thumbnail_index WHERE environment=? AND user_id=? AND cache_key=?',
      ).get(env, userId, key) as { file_id: string } | undefined
      if (stillPresent?.file_id !== row.file_id) return undefined
      this.bufferTouch(env, userId, key)
      return {
        data: Uint8Array.from(buffer),
        mediaType: row.media_type as ArkmeImageMediaType,
        bytes: buffer.byteLength,
        width: row.width,
        height: row.height,
        ...(typeof row.etag === 'string' && row.etag !== '' ? { etag: row.etag } : {}),
      }
    } catch {
      return undefined
    }
  }

  async write(
    environment: string,
    userId: number,
    cacheKey: string,
    scopeKeys: readonly string[],
    entry: MediaThumbnailEntry,
    fence?: MediaThumbnailWriteFence,
  ): Promise<boolean> {
    const env = normalizeEnv(environment)
    const key = normalizeKey(cacheKey)
    if (!isValidUserId(userId) || key === '' || !validEntry(entry)) return false
    const scopes = normalizeScopes(scopeKeys)
    const activeFence = fence ?? this.fences.capture(env, userId, scopes)
    if (!this.fences.isValid(activeFence)) return false

    const dir = this.accountDir(env, userId)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    try { securePrivateDirectorySync(dir) } catch { /* best-effort ACL */ }

    const fileId = toFileId(env, userId, key)
    const finalPath = this.filePath(env, userId, fileId)
    const partialPath = join(dir, `${fileId}.${randomUUID()}.partial`)
    const handle = await open(partialPath, 'wx', 0o600)
    try {
      await handle.writeFile(entry.data)
      await handle.sync()
    } catch (error) {
      await handle.close().catch(() => undefined)
      await unlink(partialPath).catch(() => undefined)
      throw error
    }
    await handle.close()

    if (!this.fences.isValid(activeFence)) {
      await unlink(partialPath).catch(() => undefined)
      return false
    }

    try {
      await rename(partialPath, finalPath)
      try { securePrivateFileSync(finalPath) } catch { /* best-effort ACL */ }
    } catch (error) {
      await unlink(partialPath).catch(() => undefined)
      throw error
    }

    const toUnlink: Array<{ environment: string; userId: number; fileId: string }> = []
    let committed = false
    try {
      this.transaction(() => {
        if (!this.fences.isValid(activeFence)) return
        this.flushTouchesInTransaction()
        const now = Date.now()
        this.database.prepare(`
          INSERT INTO media_thumbnail_index (environment, user_id, cache_key, file_id, media_type, bytes, width, height, etag, touched_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(environment, user_id, cache_key) DO UPDATE SET
            file_id = excluded.file_id,
            media_type = excluded.media_type,
            bytes = excluded.bytes,
            width = excluded.width,
            height = excluded.height,
            etag = excluded.etag,
            touched_at = excluded.touched_at
        `).run(env, userId, key, fileId, entry.mediaType, entry.bytes, entry.width, entry.height, entry.etag ?? null, now)
        this.database.prepare(
          'DELETE FROM media_thumbnail_scopes WHERE environment=? AND user_id=? AND cache_key=?',
        ).run(env, userId, key)
        const insertScope = this.database.prepare(
          'INSERT OR IGNORE INTO media_thumbnail_scopes (environment, user_id, scope_key, cache_key) VALUES (?, ?, ?, ?)',
        )
        for (const scope of scopes) {
          insertScope.run(env, userId, scope, key)
        }
        this.evictOverBudgetInTransaction(env, userId, key, toUnlink)
        committed = true
      })
    } finally {
      if (!committed) {
        await unlink(finalPath).catch(() => undefined)
      }
    }

    if (toUnlink.length > 0) {
      void Promise.allSettled(toUnlink.map(item => unlink(this.filePath(item.environment, item.userId, item.fileId))))
    }
    this.scheduleOrphanScanOnce(env, userId)
    return committed
  }

  invalidateScope(environment: string, userId: number, scopeKey: string): void {
    const env = normalizeEnv(environment)
    const clean = normalizeKey(scopeKey)
    if (!isValidUserId(userId) || clean === '') return
    this.fences.bumpScope(env, userId, clean)
    const fileIds: string[] = []
    this.transaction(() => {
      const rows = this.database.prepare(`
        SELECT idx.cache_key, idx.file_id
        FROM media_thumbnail_scopes s
        JOIN media_thumbnail_index idx
          ON idx.environment = s.environment AND idx.user_id = s.user_id AND idx.cache_key = s.cache_key
        WHERE s.environment=? AND s.user_id=? AND s.scope_key=?
      `).all(env, userId, clean) as Array<{ cache_key: string; file_id: string }>
      const delIndex = this.database.prepare(
        'DELETE FROM media_thumbnail_index WHERE environment=? AND user_id=? AND cache_key=?',
      )
      const delScopes = this.database.prepare(
        'DELETE FROM media_thumbnail_scopes WHERE environment=? AND user_id=? AND cache_key=?',
      )
      for (const row of rows) {
        delIndex.run(env, userId, row.cache_key)
        delScopes.run(env, userId, row.cache_key)
        this.pendingTouches.delete(`${env}:${String(userId)}:${row.cache_key}`)
        if (SAFE_FILE_ID_RE.test(row.file_id)) fileIds.push(row.file_id)
      }
      this.database.prepare(
        'DELETE FROM media_thumbnail_scopes WHERE environment=? AND user_id=? AND scope_key=?',
      ).run(env, userId, clean)
    })
    if (fileIds.length > 0) {
      void Promise.allSettled(fileIds.map(id => unlink(this.filePath(env, userId, id))))
    }
  }

  invalidateAccount(environment: string, userId: number): void {
    const env = normalizeEnv(environment)
    if (!isValidUserId(userId)) return
    this.fences.bumpAccount(env, userId)
    const fileIds: string[] = []
    this.transaction(() => {
      const rows = this.database.prepare(
        'SELECT cache_key, file_id FROM media_thumbnail_index WHERE environment=? AND user_id=?',
      ).all(env, userId) as Array<{ cache_key: string; file_id: string }>
      this.database.prepare('DELETE FROM media_thumbnail_scopes WHERE environment=? AND user_id=?').run(env, userId)
      this.database.prepare('DELETE FROM media_thumbnail_index WHERE environment=? AND user_id=?').run(env, userId)
      for (const row of rows) {
        this.pendingTouches.delete(`${env}:${String(userId)}:${row.cache_key}`)
        if (SAFE_FILE_ID_RE.test(row.file_id)) fileIds.push(row.file_id)
      }
    })
    if (fileIds.length > 0) {
      void Promise.allSettled(fileIds.map(id => unlink(this.filePath(env, userId, id))))
    }
  }

  flushTouches(): void {
    if (this.pendingTouches.size === 0) return
    try {
      this.transaction(() => { this.flushTouchesInTransaction() })
    } catch { /* ignore on shutdown */ }
  }

  private bufferTouch(environment: string, userId: number, cacheKey: string): void {
    const touchKey = `${environment}:${String(userId)}:${cacheKey}`
    this.pendingTouches.delete(touchKey)
    this.pendingTouches.set(touchKey, { environment, userId, cacheKey, touchedAt: Date.now() })
    if (this.pendingTouches.size > MAX_PENDING_TOUCHES) {
      const oldest = this.pendingTouches.keys().next().value as string | undefined
      if (oldest !== undefined) this.pendingTouches.delete(oldest)
    }
  }

  private flushTouchesInTransaction(): void {
    if (this.pendingTouches.size === 0) return
    const update = this.database.prepare(
      'UPDATE media_thumbnail_index SET touched_at=? WHERE environment=? AND user_id=? AND cache_key=? AND touched_at < ?',
    )
    for (const item of this.pendingTouches.values()) {
      update.run(item.touchedAt, item.environment, item.userId, item.cacheKey, item.touchedAt)
    }
    this.pendingTouches.clear()
  }

  private evictOverBudgetInTransaction(
    environment: string,
    userId: number,
    protectedKey: string,
    toUnlink: Array<{ environment: string; userId: number; fileId: string }>,
  ): void {
    const delIndex = this.database.prepare(
      'DELETE FROM media_thumbnail_index WHERE environment=? AND user_id=? AND cache_key=?',
    )
    const delScopes = this.database.prepare(
      'DELETE FROM media_thumbnail_scopes WHERE environment=? AND user_id=? AND cache_key=?',
    )
    const acctStats = this.database.prepare(
      'SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM media_thumbnail_index WHERE environment=? AND user_id=?',
    ).get(environment, userId) as { count: number; bytes: number }
    if (acctStats.count > MEDIA_THUMBNAIL_MAX_ITEMS_PER_ACCOUNT || acctStats.bytes > MEDIA_THUMBNAIL_MAX_BYTES_PER_ACCOUNT) {
      let count = acctStats.count
      let bytes = acctStats.bytes
      const victims = this.database.prepare(
        'SELECT cache_key, file_id, bytes FROM media_thumbnail_index WHERE environment=? AND user_id=? ORDER BY touched_at ASC',
      ).all(environment, userId) as Array<{ cache_key: string; file_id: string; bytes: number }>
      for (const row of victims) {
        if (count <= MEDIA_THUMBNAIL_MAX_ITEMS_PER_ACCOUNT && bytes <= MEDIA_THUMBNAIL_MAX_BYTES_PER_ACCOUNT) break
        if (row.cache_key === protectedKey) continue
        delIndex.run(environment, userId, row.cache_key)
        delScopes.run(environment, userId, row.cache_key)
        count -= 1
        bytes -= row.bytes
        if (SAFE_FILE_ID_RE.test(row.file_id)) toUnlink.push({ environment, userId, fileId: row.file_id })
      }
    }

    const globalStats = this.database.prepare(
      'SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM media_thumbnail_index',
    ).get() as { count: number; bytes: number }
    if (globalStats.count > MEDIA_THUMBNAIL_MAX_ITEMS_GLOBAL || globalStats.bytes > MEDIA_THUMBNAIL_MAX_BYTES_GLOBAL) {
      let count = globalStats.count
      let bytes = globalStats.bytes
      const victims = this.database.prepare(
        'SELECT environment, user_id, cache_key, file_id, bytes FROM media_thumbnail_index ORDER BY touched_at ASC',
      ).all() as Array<{ environment: string; user_id: number; cache_key: string; file_id: string; bytes: number }>
      for (const row of victims) {
        if (count <= MEDIA_THUMBNAIL_MAX_ITEMS_GLOBAL && bytes <= MEDIA_THUMBNAIL_MAX_BYTES_GLOBAL) break
        if (row.environment === environment && row.user_id === userId && row.cache_key === protectedKey) continue
        delIndex.run(row.environment, row.user_id, row.cache_key)
        delScopes.run(row.environment, row.user_id, row.cache_key)
        count -= 1
        bytes -= row.bytes
        if (SAFE_FILE_ID_RE.test(row.file_id)) {
          toUnlink.push({ environment: row.environment, userId: row.user_id, fileId: row.file_id })
        }
      }
    }
  }

  private scheduleOrphanScanOnce(environment: string, userId: number): void {
    const key = `${environment}:${String(userId)}`
    if (this.orphanScannedAccounts.has(key)) return
    this.orphanScannedAccounts.add(key)
    void this.pruneOrphanFiles(environment, userId).catch(() => undefined)
  }

  async pruneOrphanFiles(environment: string, userId: number): Promise<number> {
    const env = normalizeEnv(environment)
    if (!isValidUserId(userId)) return 0
    const dir = this.accountDir(env, userId)
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      return 0
    }
    const indexed = new Set(
      (this.database.prepare(
        'SELECT file_id FROM media_thumbnail_index WHERE environment=? AND user_id=?',
      ).all(env, userId) as Array<{ file_id: string }>).map(row => row.file_id),
    )
    const now = Date.now()
    let removed = 0
    for (const name of names.slice(0, MAX_ORPHAN_SCAN_ENTRIES)) {
      const full = join(dir, name)
      if (name.endsWith('.partial')) {
        const info = await lstat(full).catch(() => undefined)
        if (info?.isFile() && now - info.mtimeMs >= PARTIAL_ORPHAN_AGE_MS) {
          await unlink(full).catch(() => undefined)
          removed += 1
        }
        continue
      }
      if (name.endsWith('.thumb')) {
        const fileId = name.slice(0, -'.thumb'.length)
        if (!SAFE_FILE_ID_RE.test(fileId) || !indexed.has(fileId)) {
          await unlink(full).catch(() => undefined)
          removed += 1
        }
      }
    }
    return removed
  }
}

/** Bounded in-memory fallback implementation for tests / environments without SQLite stateStore. */
export class InMemoryMediaThumbnailCache implements MediaThumbnailStorePort {
  private readonly fences = new FenceTracker()
  private readonly entries = new Map<string, {
    environment: string
    userId: number
    cacheKey: string
    scopes: Set<string>
    entry: MediaThumbnailEntry
  }>()
  private totalBytes = 0

  private fullKey(environment: string, userId: number, cacheKey: string): string {
    return `${normalizeEnv(environment)}:${String(userId)}:${normalizeKey(cacheKey)}`
  }

  captureFence(environment: string, userId: number, scopeKeys: readonly string[]): MediaThumbnailWriteFence {
    return this.fences.capture(environment, userId, scopeKeys)
  }

  isFenceValid(fence: MediaThumbnailWriteFence): boolean {
    return this.fences.isValid(fence)
  }

  peekDimensions(environment: string, userId: number, cacheKey: string): MediaThumbnailDimensions | undefined {
    const item = this.entries.get(this.fullKey(environment, userId, cacheKey))
    if (item === undefined || item.entry.width <= 0 || item.entry.height <= 0) return undefined
    return { width: item.entry.width, height: item.entry.height }
  }

  async read(environment: string, userId: number, cacheKey: string): Promise<MediaThumbnailEntry | undefined> {
    const key = this.fullKey(environment, userId, cacheKey)
    const item = this.entries.get(key)
    if (item === undefined) return undefined
    this.entries.delete(key)
    this.entries.set(key, item)
    return {
      ...item.entry,
      data: Uint8Array.from(item.entry.data),
    }
  }

  async write(
    environment: string,
    userId: number,
    cacheKey: string,
    scopeKeys: readonly string[],
    entry: MediaThumbnailEntry,
    fence?: MediaThumbnailWriteFence,
  ): Promise<boolean> {
    const env = normalizeEnv(environment)
    const cleanKey = normalizeKey(cacheKey)
    if (!isValidUserId(userId) || cleanKey === '' || !validEntry(entry)) return false
    const scopes = normalizeScopes(scopeKeys)
    const activeFence = fence ?? this.fences.capture(env, userId, scopes)
    if (!this.fences.isValid(activeFence)) return false
    const key = this.fullKey(env, userId, cleanKey)
    const existing = this.entries.get(key)
    if (existing !== undefined) {
      this.totalBytes = Math.max(0, this.totalBytes - existing.entry.bytes)
      this.entries.delete(key)
    }
    this.entries.set(key, {
      environment: env,
      userId,
      cacheKey: cleanKey,
      scopes: new Set(scopes),
      entry: { ...entry, data: Uint8Array.from(entry.data) },
    })
    this.totalBytes += entry.bytes
    while (this.entries.size > MEDIA_THUMBNAIL_MAX_ITEMS_PER_ACCOUNT || this.totalBytes > MEDIA_THUMBNAIL_MAX_BYTES_PER_ACCOUNT) {
      const oldestKey = this.entries.keys().next().value as string | undefined
      if (oldestKey === undefined || oldestKey === key) break
      const victim = this.entries.get(oldestKey)
      if (victim !== undefined) this.totalBytes = Math.max(0, this.totalBytes - victim.entry.bytes)
      this.entries.delete(oldestKey)
    }
    return true
  }

  invalidateScope(environment: string, userId: number, scopeKey: string): void {
    const env = normalizeEnv(environment)
    const clean = normalizeKey(scopeKey)
    if (!isValidUserId(userId) || clean === '') return
    this.fences.bumpScope(env, userId, clean)
    for (const [key, item] of this.entries) {
      if (item.environment === env && item.userId === userId && item.scopes.has(clean)) {
        this.totalBytes = Math.max(0, this.totalBytes - item.entry.bytes)
        this.entries.delete(key)
      }
    }
  }

  invalidateAccount(environment: string, userId: number): void {
    const env = normalizeEnv(environment)
    if (!isValidUserId(userId)) return
    this.fences.bumpAccount(env, userId)
    for (const [key, item] of this.entries) {
      if (item.environment === env && item.userId === userId) {
        this.totalBytes = Math.max(0, this.totalBytes - item.entry.bytes)
        this.entries.delete(key)
      }
    }
  }
}
