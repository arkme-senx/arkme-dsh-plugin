// PARITY_SPEC: docs/feature-parity/miniapp-unified-cache.md (跨端对齐必读：桌面端 mp.local 落盘、独立 mp.cache 物理隔离桶与代次防复活)
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { MINIAPP_ID_RE, type DesktopMiniAppSessionInternal } from './types.js'
import type { MiniAppPrivacyTier, MiniAppTrustTier } from '../types.js'

export const MINIAPP_LEGACY_CACHE_PREFIX = '__cache__:'
export const MINIAPP_CACHE_MAX_TOTAL_BYTES = 2 * 1024 * 1024
export const MINIAPP_CACHE_MAX_KEYS = 200
export const MINIAPP_CACHE_MAX_KEY_BYTES = 128
export const MINIAPP_CACHE_MAX_VALUE_BYTES = 128 * 1024
export const MINIAPP_CACHE_MAX_BATCH_KEYS = 20
export const MINIAPP_CACHE_MAX_BATCH_BYTES = 256 * 1024
export const MINIAPP_CACHE_MAX_BOOT_BYTES = 128 * 1024
export const MINIAPP_CACHE_DEFAULT_TTL_MS = 24 * 60 * 60 * 1000
export const LOCAL_FIRST_META_MAX_AGE_MS = 24 * 60 * 60 * 1000
/** Bounded offline grace window when live resolve-install fails due to transport/network outage. */
export const LOCAL_FIRST_OFFLINE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

export interface DesktopMiniAppCacheEntryRecord {
  value: string
  updatedAt: number
  expiresAt: number
  boot?: boolean
}

interface PersistedCacheFile {
  version: 1
  entries: Record<string, DesktopMiniAppCacheEntryRecord>
}

export interface DesktopResolvedCloudMeta {
  extensionId: string
  version: string
  artifactSha256: string
  manifestSha256: string
  dirName: string
  name: string
  trustTier: MiniAppTrustTier
  systemSlug?: string
  visibility?: string
  firstPartyOfficial?: boolean
  privacyTier?: MiniAppPrivacyTier
  hasTeamScopes?: boolean
  openPolicyMode?: string
  miniAppKind?: string
  hasRoomCapability?: boolean
  savedAt: number
  lastOpenedAt: number
  revoked?: boolean
}

export interface DesktopMiniAppStorageItemStats {
  extensionId: string
  name: string
  cacheBytes: number
  legacyCacheBytes: number
  cleanableCacheBytes: number
  activeBundleBytes: number
  inactiveBundleBytes: number
  bundleBytes: number
  localSaveBytes: number
  localSaveKeyCount: number
  totalBytes: number
  lastOpenedAt: number
  isStrictIsolated: boolean
}

export interface DesktopMiniAppStorageSummary {
  cleanableCacheBytes: number
  inactiveBundleBytes: number
  activeBundleBytes: number
  protectedLocalSaveBytes: number
  totalBytes: number
  items: DesktopMiniAppStorageItemStats[]
}

function sanitizeSegment(raw: string, fallback = 'default'): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]/g, '_')
  return cleaned !== '' && cleaned !== '.' && cleaned !== '..' ? cleaned : fallback
}

function normalizeUserScope(environment: string, userId: number): string {
  const env = sanitizeSegment(environment || 'prod', 'prod')
  const uid = Number.isFinite(userId) && userId > 0 ? Math.trunc(userId) : 0
  return `${env}_u${uid}`
}

function isValidKey(k: string, maxBytes: number): boolean {
  if (!k || k.includes('\0')) return false
  const len = Buffer.byteLength(k, 'utf8')
  return len >= 1 && len <= maxBytes
}

function writeJsonAtomicSync(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  fs.writeFileSync(tmpPath, JSON.stringify(data), 'utf8')
  fs.renameSync(tmpPath, filePath)
}

function normalizeRealPath(p: string): string {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

function removeFileIfExistsSync(filePath: string): void {
  try {
    fs.unlinkSync(filePath)
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
  }
}

async function computeDirectoryBytes(dirPath: string): Promise<number> {
  let total = 0
  let entries: fs.Dirent[]
  try {
    entries = await fsp.readdir(dirPath, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      total += await computeDirectoryBytes(full)
    } else if (entry.isFile()) {
      try {
        const st = await fsp.stat(full)
        total += st.size
      } catch {
        // ignore concurrent unlink
      }
    }
  }
  return total
}

function parseExtensionIdFromBundleDir(dirName: string): string | undefined {
  const sysMatch = /^sys-[a-z0-9-]+-(mp-[a-f0-9]{32})-/i.exec(dirName)
  if (sysMatch?.[1]) return sysMatch[1].toLowerCase()
  const stdMatch = /^(mp-[a-f0-9]{32})-/i.exec(dirName)
  if (stdMatch?.[1]) return stdMatch[1].toLowerCase()
  return undefined
}

export class DesktopMiniAppLocalStorageManager {
  private readonly persistToDisk: boolean
  private readonly ownerSegment: string
  private readonly localKVRoot: string
  private readonly appCacheRoot: string
  private readonly resolvedMetaRoot: string
  private readonly complianceRoot: string
  private readonly cacheEpochs = new Map<string, number>()
  private readonly userEpochFloor = new Map<string, number>()
  private readonly localKVCache = new Map<string, Map<string, string>>()
  private readonly appCacheMem = new Map<string, Map<string, DesktopMiniAppCacheEntryRecord>>()
  private readonly ephemeralSessionCache = new WeakMap<DesktopMiniAppSessionInternal, Map<string, DesktopMiniAppCacheEntryRecord>>()

  constructor(
    cacheDir: string,
    bundleCacheDir: string,
    persistToDisk: boolean,
  ) {
    this.persistToDisk = persistToDisk
    const base = path.basename(bundleCacheDir)
    this.ownerSegment = sanitizeSegment(base.replace(/^bundles-/, ''), 'default')
    this.localKVRoot = path.join(cacheDir, `local-kv-${this.ownerSegment}`)
    this.appCacheRoot = path.join(cacheDir, `app-cache-${this.ownerSegment}`)
    this.resolvedMetaRoot = path.join(cacheDir, `resolved-meta-${this.ownerSegment}`)
    this.complianceRoot = path.join(cacheDir, `compliance-${this.ownerSegment}`)
  }

  private scopeKey(environment: string, userId: number, extensionId: string): string {
    return `${normalizeUserScope(environment, userId)}:${extensionId}`
  }

  getCacheEpoch(environment: string, userId: number, extensionId: string): number {
    const userPrefix = normalizeUserScope(environment, userId)
    const floor = this.userEpochFloor.get(userPrefix) ?? 0
    return Math.max(floor, this.cacheEpochs.get(this.scopeKey(environment, userId, extensionId)) ?? 0)
  }

  bumpCacheEpoch(environment: string, userId: number, extensionId: string): number {
    const key = this.scopeKey(environment, userId, extensionId)
    const next = this.getCacheEpoch(environment, userId, extensionId) + 1
    this.cacheEpochs.set(key, next)
    return next
  }

  bumpAllEpochsForUser(environment: string, userId: number): void {
    const userPrefix = normalizeUserScope(environment, userId)
    const prefix = `${userPrefix}:`
    let maxSeen = this.userEpochFloor.get(userPrefix) ?? 0
    const allKeys = new Set<string>()
    for (const [k, v] of this.cacheEpochs.entries()) {
      if (k.startsWith(prefix)) {
        allKeys.add(k)
        if (v > maxSeen) maxSeen = v
      }
    }
    for (const k of this.appCacheMem.keys()) {
      if (k.startsWith(prefix)) allKeys.add(k)
    }
    for (const k of this.localKVCache.keys()) {
      if (k.startsWith(prefix)) allKeys.add(k)
    }
    const nextFloor = maxSeen + 1
    this.userEpochFloor.set(userPrefix, nextFloor)
    for (const k of allKeys) {
      this.cacheEpochs.set(k, nextFloor)
    }
    for (const k of [...this.appCacheMem.keys()]) {
      if (k.startsWith(prefix)) this.appCacheMem.delete(k)
    }
  }

  private shouldPersistSession(session: DesktopMiniAppSessionInternal): boolean {
    if (!this.persistToDisk) return false
    if (session.privacyTier === 'strict_isolated') return false
    if (typeof session.userId !== 'number' || session.userId <= 0) return false
    return MINIAPP_ID_RE.test(session.extensionId)
  }

  private localKVPath(environment: string, userId: number, extensionId: string): string {
    return path.join(this.localKVRoot, normalizeUserScope(environment, userId), `${sanitizeSegment(extensionId)}.json`)
  }

  private appCachePath(environment: string, userId: number, extensionId: string): string {
    return path.join(this.appCacheRoot, normalizeUserScope(environment, userId), `${sanitizeSegment(extensionId)}.json`)
  }

  private resolvedMetaPath(environment: string, userId: number, extensionId: string): string {
    return path.join(this.resolvedMetaRoot, normalizeUserScope(environment, userId), `${sanitizeSegment(extensionId)}.json`)
  }

  // --- Persistent mp.local.* (never persisted for strict_isolated or unpublished local previews) ---

  getLocalKVMap(environment: string, session: DesktopMiniAppSessionInternal): Map<string, string> {
    if (!this.shouldPersistSession(session)) {
      return session.localOnlyKV
    }
    const uid = session.userId ?? 0
    const key = this.scopeKey(environment, uid, session.extensionId)
    const existing = this.localKVCache.get(key)
    if (existing) return existing
    const loaded = this.readLocalKVFromDisk(environment, uid, session.extensionId)
    this.localKVCache.set(key, loaded)
    return loaded
  }

  persistLocalKVMap(environment: string, session: DesktopMiniAppSessionInternal, store: Map<string, string>): void {
    if (!this.shouldPersistSession(session)) return
    const filePath = this.localKVPath(environment, session.userId ?? 0, session.extensionId)
    if (store.size === 0) {
      removeFileIfExistsSync(filePath)
      return
    }
    const obj: Record<string, string> = {}
    for (const [k, v] of store.entries()) obj[k] = v
    writeJsonAtomicSync(filePath, obj)
  }

  private readLocalKVFromDisk(environment: string, userId: number, extensionId: string): Map<string, string> {
    const out = new Map<string, string>()
    if (!this.persistToDisk || userId <= 0 || !MINIAPP_ID_RE.test(extensionId)) return out
    const filePath = this.localKVPath(environment, userId, extensionId)
    try {
      const raw = fs.readFileSync(filePath, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string') out.set(k, v)
        }
      }
    } catch {
      // missing or corrupt file treated as empty without crashing startup
    }
    return out
  }

  // --- Dedicated mp.cache.* store (physically isolated from mp.local.* user saves, auto-LRU) ---

  private getAppCacheMap(environment: string, userId: number, extensionId: string): Map<string, DesktopMiniAppCacheEntryRecord> {
    const key = this.scopeKey(environment, userId, extensionId)
    const existing = this.appCacheMem.get(key)
    if (existing) return existing
    const loaded = new Map<string, DesktopMiniAppCacheEntryRecord>()
    if (this.persistToDisk && userId > 0 && MINIAPP_ID_RE.test(extensionId)) {
      const filePath = this.appCachePath(environment, userId, extensionId)
      try {
        const raw = fs.readFileSync(filePath, 'utf8')
        const parsed = JSON.parse(raw) as Partial<PersistedCacheFile>
        const entries = parsed?.entries
        if (entries && typeof entries === 'object' && !Array.isArray(entries)) {
          const now = Date.now()
          for (const [k, rec] of Object.entries(entries)) {
            if (!rec || typeof rec !== 'object' || typeof rec.value !== 'string') continue
            const expiresAt = typeof rec.expiresAt === 'number' ? rec.expiresAt : 0
            if (expiresAt > 0 && expiresAt <= now) continue
            loaded.set(k, {
              value: rec.value,
              updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : now,
              expiresAt,
              ...(rec.boot ? { boot: true } : {}),
            })
          }
        }
      } catch {
        // corrupt cache is silently discarded and rebuilt
      }
    }
    this.appCacheMem.set(key, loaded)
    return loaded
  }

  private persistAppCacheMap(
    environment: string,
    userId: number,
    extensionId: string,
    map: Map<string, DesktopMiniAppCacheEntryRecord>,
  ): void {
    if (!this.persistToDisk || userId <= 0 || !MINIAPP_ID_RE.test(extensionId)) return
    const filePath = this.appCachePath(environment, userId, extensionId)
    if (map.size === 0) {
      removeFileIfExistsSync(filePath)
      return
    }
    const entries: Record<string, DesktopMiniAppCacheEntryRecord> = {}
    for (const [k, v] of map.entries()) entries[k] = v
    const payload: PersistedCacheFile = { version: 1, entries }
    writeJsonAtomicSync(filePath, payload)
  }

  private computeCacheBytes(map: Map<string, DesktopMiniAppCacheEntryRecord>): number {
    let total = 0
    for (const [k, v] of map.entries()) {
      total += Buffer.byteLength(k, 'utf8') + Buffer.byteLength(v.value, 'utf8')
    }
    return total
  }

  private pruneExpiredAndEnforceLRU(map: Map<string, DesktopMiniAppCacheEntryRecord>, now: number): void {
    for (const [k, rec] of map.entries()) {
      if (rec.expiresAt > 0 && rec.expiresAt <= now) {
        map.delete(k)
      }
    }
    if (map.size <= MINIAPP_CACHE_MAX_KEYS && this.computeCacheBytes(map) <= MINIAPP_CACHE_MAX_TOTAL_BYTES) {
      return
    }
    const sorted = [...map.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)
    let totalBytes = this.computeCacheBytes(map)
    for (const [k, rec] of sorted) {
      if (map.size <= MINIAPP_CACHE_MAX_KEYS && totalBytes <= MINIAPP_CACHE_MAX_TOTAL_BYTES) break
      map.delete(k)
      totalBytes -= Buffer.byteLength(k, 'utf8') + Buffer.byteLength(rec.value, 'utf8')
    }
  }

  /**
   * Builds the Frame-0 synchronous `window.__ARKME_BOOT_CACHE__` JSON literal (<= 128 KiB encoded UTF-8).
   * Always returns `{}` for `strict_isolated` or anonymous (`userId <= 0`) sessions.
   */
  readBootSnapshotObject(environment: string, session: DesktopMiniAppSessionInternal): Record<string, string> {
    if (session.privacyTier === 'strict_isolated') return {}
    const uid = typeof session.userId === 'number' ? session.userId : 0
    if (uid <= 0) return {}
    const map = this.getAppCacheMap(environment, uid, session.extensionId)
    const now = Date.now()
    const bootEntries: Array<[string, DesktopMiniAppCacheEntryRecord]> = []
    for (const [k, rec] of map.entries()) {
      if (!rec.boot) continue
      if (rec.expiresAt > 0 && rec.expiresAt <= now) continue
      bootEntries.push([k, rec])
    }
    bootEntries.sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    const out: Record<string, string> = {}
    let totalBytes = 2
    for (const [k, rec] of bootEntries) {
      const pairBytes = Buffer.byteLength(JSON.stringify(k), 'utf8') + Buffer.byteLength(JSON.stringify(rec.value), 'utf8') + (Object.keys(out).length === 0 ? 1 : 2)
      if (totalBytes + pairBytes > MINIAPP_CACHE_MAX_BOOT_BYTES) continue
      out[k] = rec.value
      totalBytes += pairBytes
    }
    return out
  }

  handleCacheMethod(
    environment: string,
    session: DesktopMiniAppSessionInternal,
    method: string,
    params: Record<string, unknown>,
    capturedEpoch?: number,
  ): { ok: true; data: unknown } | { ok: false; code: string; message: string } {
    if (session.privacyTier === 'strict_isolated') {
      return { ok: false, code: 'permission_denied', message: 'privacy_tier="strict_isolated" 小程序禁止使用持久化缓存' }
    }
    const uid = typeof session.userId === 'number' && session.userId > 0 ? session.userId : 0
    const isAnonymous = uid <= 0
    const currentEpoch = isAnonymous ? 0 : this.getCacheEpoch(environment, uid, session.extensionId)
    let map: Map<string, DesktopMiniAppCacheEntryRecord>
    if (isAnonymous) {
      let ephem = this.ephemeralSessionCache.get(session)
      if (!ephem) {
        ephem = new Map<string, DesktopMiniAppCacheEntryRecord>()
        this.ephemeralSessionCache.set(session, ephem)
      }
      map = ephem
    } else {
      map = this.getAppCacheMap(environment, uid, session.extensionId)
    }
    const now = Date.now()

    if (method === 'mp.cache.get') {
      if (!Array.isArray(params.keys) || params.keys.length === 0 || params.keys.length > MINIAPP_CACHE_MAX_BATCH_KEYS) {
        return { ok: false, code: 'invalid_request', message: 'mp.cache.get 需要 1..20 个合法 keys' }
      }
      const items: Record<string, string | null> = {}
      let responseBytes = 2
      let pruned = false
      for (const rawKey of params.keys) {
        if (typeof rawKey !== 'string' || !isValidKey(rawKey, MINIAPP_CACHE_MAX_KEY_BYTES)) {
          return { ok: false, code: 'invalid_request', message: '缓存键名不合法（1..128 字节且不含空字符）' }
        }
        const rec = map.get(rawKey)
        let val: string | null = null
        if (rec) {
          if (rec.expiresAt > 0 && rec.expiresAt <= now) {
            map.delete(rawKey)
            pruned = true
          } else {
            val = rec.value
          }
        }
        responseBytes += Buffer.byteLength(JSON.stringify(rawKey), 'utf8') + Buffer.byteLength(JSON.stringify(val), 'utf8') + 2
        if (responseBytes > MINIAPP_CACHE_MAX_BATCH_BYTES) {
          return { ok: false, code: 'payload_too_large', message: '单批缓存读取总大小超过 256 KiB 上限' }
        }
        items[rawKey] = val
      }
      if (pruned) {
        this.persistAppCacheMap(environment, uid, session.extensionId, map)
      }
      return { ok: true, data: { items, epoch: currentEpoch } }
    }

    if (method === 'mp.cache.set') {
      if (capturedEpoch !== undefined && capturedEpoch !== currentEpoch) {
        return {
          ok: true,
          data: { ignored_stale_epoch: true, epoch: currentEpoch, key_count: map.size, bytes_used: this.computeCacheBytes(map) },
        }
      }
      const rawItems = params.items
      if (!rawItems || typeof rawItems !== 'object' || Array.isArray(rawItems)) {
        return { ok: false, code: 'invalid_request', message: 'mp.cache.set 需要非空 items 对象' }
      }
      const entries = Object.entries(rawItems as Record<string, unknown>)
      if (entries.length === 0 || entries.length > MINIAPP_CACHE_MAX_BATCH_KEYS) {
        return { ok: false, code: 'invalid_request', message: '单批缓存写入键数必须在 1..20 之间' }
      }
      const ttlMs = typeof params.ttl_ms === 'number' && Number.isFinite(params.ttl_ms) && params.ttl_ms >= 0
        ? Math.min(Math.trunc(params.ttl_ms), 30 * 24 * 60 * 60 * 1000)
        : MINIAPP_CACHE_DEFAULT_TTL_MS
      const bootKeySet = new Set<string>(
        Array.isArray(params.boot_keys) ? params.boot_keys.filter((k): k is string => typeof k === 'string') : [],
      )
      let batchBytes = 2
      const validated: Array<[string, string]> = []
      for (const [k, v] of entries) {
        if (!isValidKey(k, MINIAPP_CACHE_MAX_KEY_BYTES)) {
          return { ok: false, code: 'invalid_request', message: '缓存键名不合法（1..128 字节且不含空字符）' }
        }
        if (typeof v !== 'string') {
          return { ok: false, code: 'invalid_request', message: 'mp.cache.set 所有值必须为字符串' }
        }
        if (Buffer.byteLength(v, 'utf8') > MINIAPP_CACHE_MAX_VALUE_BYTES) {
          return { ok: false, code: 'payload_too_large', message: '单条缓存值超过 128 KiB 上限' }
        }
        batchBytes += Buffer.byteLength(JSON.stringify(k), 'utf8') + Buffer.byteLength(JSON.stringify(v), 'utf8') + 2
        if (batchBytes > MINIAPP_CACHE_MAX_BATCH_BYTES) {
          return { ok: false, code: 'payload_too_large', message: '单批缓存写入总大小超过 256 KiB 上限' }
        }
        validated.push([k, v])
      }
      const expiresAt = ttlMs > 0 ? now + ttlMs : 0
      for (const [k, v] of validated) {
        map.set(k, {
          value: v,
          updatedAt: now,
          expiresAt,
          ...(bootKeySet.has(k) ? { boot: true } : {}),
        })
      }
      this.pruneExpiredAndEnforceLRU(map, now)
      this.persistAppCacheMap(environment, uid, session.extensionId, map)
      return {
        ok: true,
        data: {
          key_count: map.size,
          bytes_used: this.computeCacheBytes(map),
          max_bytes: MINIAPP_CACHE_MAX_TOTAL_BYTES,
          max_keys: MINIAPP_CACHE_MAX_KEYS,
          epoch: currentEpoch,
        },
      }
    }

    if (method === 'mp.cache.remove') {
      if (!Array.isArray(params.keys) || params.keys.length === 0 || params.keys.length > MINIAPP_CACHE_MAX_BATCH_KEYS) {
        return { ok: false, code: 'invalid_request', message: 'mp.cache.remove 需要 1..20 个合法 keys' }
      }
      for (const rawKey of params.keys) {
        if (typeof rawKey !== 'string' || !isValidKey(rawKey, MINIAPP_CACHE_MAX_KEY_BYTES)) {
          return { ok: false, code: 'invalid_request', message: '缓存键名不合法' }
        }
        map.delete(rawKey)
      }
      this.persistAppCacheMap(environment, uid, session.extensionId, map)
      return { ok: true, data: { key_count: map.size, bytes_used: this.computeCacheBytes(map), epoch: currentEpoch } }
    }

    if (method === 'mp.cache.getMeta') {
      this.pruneExpiredAndEnforceLRU(map, now)
      return {
        ok: true,
        data: {
          key_count: map.size,
          bytes_used: this.computeCacheBytes(map),
          max_bytes: MINIAPP_CACHE_MAX_TOTAL_BYTES,
          max_keys: MINIAPP_CACHE_MAX_KEYS,
          epoch: currentEpoch,
        },
      }
    }

    if (method === 'mp.cache.clear') {
      const nextEpoch = this.bumpCacheEpoch(environment, uid, session.extensionId)
      map.clear()
      this.persistAppCacheMap(environment, uid, session.extensionId, map)
      return { ok: true, data: { cleared: true, key_count: 0, bytes_used: 0, epoch: nextEpoch } }
    }

    return { ok: false, code: 'method_not_found', message: `不支持的 cache 方法: ${method}` }
  }

  // --- Verified Cloud Meta Cache (Local-First Open Fast-Path) ---

  readResolvedCloudMeta(environment: string, userId: number, extensionId: string): DesktopResolvedCloudMeta | undefined {
    if (!this.persistToDisk || userId <= 0 || !MINIAPP_ID_RE.test(extensionId)) return undefined
    const filePath = this.resolvedMetaPath(environment, userId, extensionId)
    try {
      const raw = fs.readFileSync(filePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<DesktopResolvedCloudMeta>
      if (
        parsed.extensionId !== extensionId ||
        typeof parsed.version !== 'string' || parsed.version.trim() === '' ||
        typeof parsed.artifactSha256 !== 'string' || parsed.artifactSha256.length < 12 ||
        typeof parsed.manifestSha256 !== 'string' || parsed.manifestSha256.length < 12 ||
        typeof parsed.dirName !== 'string' || parsed.dirName.trim() === '' ||
        typeof parsed.savedAt !== 'number' || !Number.isFinite(parsed.savedAt) || parsed.savedAt <= 0 ||
        typeof parsed.lastOpenedAt !== 'number' || !Number.isFinite(parsed.lastOpenedAt) || parsed.lastOpenedAt < 0 ||
        (parsed.trustTier !== 'system' && parsed.trustTier !== 'official' && parsed.trustTier !== 'community') ||
        (parsed.visibility !== undefined && typeof parsed.visibility !== 'string') ||
        (parsed.openPolicyMode !== undefined && typeof parsed.openPolicyMode !== 'string')
      ) {
        return undefined
      }
      return parsed as DesktopResolvedCloudMeta
    } catch {
      return undefined
    }
  }

  writeResolvedCloudMeta(environment: string, userId: number, meta: DesktopResolvedCloudMeta): void {
    if (!this.persistToDisk || userId <= 0 || !MINIAPP_ID_RE.test(meta.extensionId)) return
    writeJsonAtomicSync(this.resolvedMetaPath(environment, userId, meta.extensionId), meta)
  }

  deleteResolvedCloudMeta(environment: string, userId: number, extensionId: string): void {
    if (!this.persistToDisk || userId <= 0 || !MINIAPP_ID_RE.test(extensionId)) return
    removeFileIfExistsSync(this.resolvedMetaPath(environment, userId, extensionId))
  }

  private compliancePolicyPath(environment: string, userId: number): string {
    return path.join(this.complianceRoot, `${normalizeUserScope(environment, userId)}.json`)
  }

  readCompliancePolicy(environment: string, userId: number): import('../compliance-policy.js').MiniAppCompliancePolicy | undefined {
    if (!this.persistToDisk || userId <= 0) return undefined
    try {
      const raw = fs.readFileSync(this.compliancePolicyPath(environment, userId), 'utf8')
      const parsed = JSON.parse(raw) as Partial<import('../compliance-policy.js').MiniAppCompliancePolicy>
      if (!parsed || typeof parsed !== 'object' || typeof parsed.mode !== 'string') return undefined
      return {
        version: typeof parsed.version === 'number' && Number.isFinite(parsed.version) ? Math.trunc(parsed.version) : 0,
        mode: parsed.mode === 'games_only' || parsed.mode === 'market_off' ? parsed.mode : 'normal',
        effectiveForUser: parsed.effectiveForUser === true,
        marketMiniAppEntryEnabled: parsed.marketMiniAppEntryEnabled !== false,
        gameEntryEnabled: parsed.gameEntryEnabled !== false,
        includeTeamMiniApps: parsed.includeTeamMiniApps === true,
        takedownNotice: typeof parsed.takedownNotice === 'string' && parsed.takedownNotice.trim() !== ''
          ? parsed.takedownNotice.trim()
          : '该小程序已下架，暂无法使用',
        offlineGraceSeconds: typeof parsed.offlineGraceSeconds === 'number' && parsed.offlineGraceSeconds >= 60
          ? Math.trunc(parsed.offlineGraceSeconds)
          : 86_400,
        exemptExtensionIds: Array.isArray(parsed.exemptExtensionIds)
          ? parsed.exemptExtensionIds.filter((x): x is string => typeof x === 'string')
          : [],
        serverTimeMs: typeof parsed.serverTimeMs === 'number' ? Math.trunc(parsed.serverTimeMs) : 0,
        fetchedAtMs: typeof parsed.fetchedAtMs === 'number' ? Math.trunc(parsed.fetchedAtMs) : 0,
      }
    } catch {
      return undefined
    }
  }

  writeCompliancePolicy(environment: string, userId: number, policy: import('../compliance-policy.js').MiniAppCompliancePolicy): void {
    if (!this.persistToDisk || userId <= 0) return
    writeJsonAtomicSync(this.compliancePolicyPath(environment, userId), policy)
  }

  // --- Storage Summary & Safe Cleanup (never touches bare mp.local user saves!) ---

  async inspectStorageSummary(input: {
    environment: string
    userId: number
    bundleCacheDir: string
    extensionId?: string
    knownNames?: ReadonlyMap<string, string>
  }): Promise<DesktopMiniAppStorageSummary> {
    const scopeDir = normalizeUserScope(input.environment, input.userId)
    const filterExt = input.extensionId?.trim() || ''
    const byExt = new Map<string, DesktopMiniAppStorageItemStats>()

    const ensureEntry = (extId: string): DesktopMiniAppStorageItemStats => {
      let item = byExt.get(extId)
      if (!item) {
        const meta = this.readResolvedCloudMeta(input.environment, input.userId, extId)
        item = {
          extensionId: extId,
          name: input.knownNames?.get(extId) || meta?.name || extId,
          cacheBytes: 0,
          legacyCacheBytes: 0,
          cleanableCacheBytes: 0,
          activeBundleBytes: 0,
          inactiveBundleBytes: 0,
          bundleBytes: 0,
          localSaveBytes: 0,
          localSaveKeyCount: 0,
          totalBytes: 0,
          lastOpenedAt: meta?.lastOpenedAt ?? meta?.savedAt ?? 0,
          isStrictIsolated: meta?.privacyTier === 'strict_isolated',
        }
        byExt.set(extId, item)
      }
      return item
    }

    // 1. Scan dedicated app-cache files
    const appCacheScopeDir = path.join(this.appCacheRoot, scopeDir)
    try {
      const files = await fsp.readdir(appCacheScopeDir)
      for (const file of files) {
        if (!file.endsWith('.json')) continue
        const extId = file.slice(0, -5)
        if (!MINIAPP_ID_RE.test(extId) || (filterExt && extId !== filterExt)) continue
        const full = path.join(appCacheScopeDir, file)
        try {
          const st = await fsp.stat(full)
          if (st.isFile() && st.size > 0) {
            const item = ensureEntry(extId)
            item.cacheBytes += st.size
          }
        } catch {
          // ignore
        }
      }
    } catch {
      // dir absent
    }

    // 2. Scan local-kv files, strictly separating __cache__:* prefix vs protected bare user saves
    const localKVScopeDir = path.join(this.localKVRoot, scopeDir)
    try {
      const files = await fsp.readdir(localKVScopeDir)
      for (const file of files) {
        if (!file.endsWith('.json')) continue
        const extId = file.slice(0, -5)
        if (!MINIAPP_ID_RE.test(extId) || (filterExt && extId !== filterExt)) continue
        const map = this.readLocalKVFromDisk(input.environment, input.userId, extId)
        if (map.size === 0) continue
        const item = ensureEntry(extId)
        for (const [k, v] of map.entries()) {
          const bytes = Buffer.byteLength(k, 'utf8') + Buffer.byteLength(v, 'utf8')
          if (k.startsWith(MINIAPP_LEGACY_CACHE_PREFIX)) {
            item.legacyCacheBytes += bytes
          } else {
            item.localSaveBytes += bytes
            item.localSaveKeyCount += 1
          }
        }
      }
    } catch {
      // dir absent
    }

    // 3. Scan unpacked bundle directories, distinguishing latest/active dir vs older inactive versions
    const bundlesByExt = new Map<string, Array<{ dirName: string; fullPath: string; bytes: number; mtimeMs: number }>>()
    try {
      const entries = await fsp.readdir(input.bundleCacheDir, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const extId = parseExtensionIdFromBundleDir(entry.name)
        if (!extId || (filterExt && extId !== filterExt)) continue
        const fullPath = path.join(input.bundleCacheDir, entry.name)
        const bytes = await computeDirectoryBytes(fullPath)
        let mtimeMs = 0
        try {
          mtimeMs = (await fsp.stat(fullPath)).mtimeMs
        } catch {
          // ignore
        }
        const list = bundlesByExt.get(extId) ?? []
        list.push({ dirName: entry.name, fullPath, bytes, mtimeMs })
        bundlesByExt.set(extId, list)
      }
    } catch {
      // dir absent
    }

    for (const [extId, dirs] of bundlesByExt.entries()) {
      const item = ensureEntry(extId)
      const meta = this.readResolvedCloudMeta(input.environment, input.userId, extId)
      dirs.sort((a, b) => b.mtimeMs - a.mtimeMs)
      const activeDirName = meta?.dirName && dirs.some((d) => d.dirName === meta.dirName)
        ? meta.dirName
        : dirs[0]?.dirName
      for (const d of dirs) {
        if (d.dirName === activeDirName) {
          item.activeBundleBytes += d.bytes
        } else {
          item.inactiveBundleBytes += d.bytes
        }
        if (d.mtimeMs > item.lastOpenedAt) item.lastOpenedAt = Math.round(d.mtimeMs)
      }
      item.bundleBytes = item.activeBundleBytes + item.inactiveBundleBytes
    }

    if (filterExt && !byExt.has(filterExt) && MINIAPP_ID_RE.test(filterExt)) {
      ensureEntry(filterExt)
    }

    const items = [...byExt.values()].map((item) => {
      item.cleanableCacheBytes = item.cacheBytes + item.legacyCacheBytes + item.inactiveBundleBytes
      item.totalBytes = item.cacheBytes + item.legacyCacheBytes + item.bundleBytes + item.localSaveBytes
      return item
    }).sort((a, b) => b.totalBytes - a.totalBytes || b.lastOpenedAt - a.lastOpenedAt)

    return {
      cleanableCacheBytes: items.reduce((sum, i) => sum + i.cleanableCacheBytes, 0),
      inactiveBundleBytes: items.reduce((sum, i) => sum + i.inactiveBundleBytes, 0),
      activeBundleBytes: items.reduce((sum, i) => sum + i.activeBundleBytes, 0),
      protectedLocalSaveBytes: items.reduce((sum, i) => sum + i.localSaveBytes, 0),
      totalBytes: items.reduce((sum, i) => sum + i.totalBytes, 0),
      items,
    }
  }

  /**
   * Clears ONLY rebuildable caches (`app-cache`, `__cache__:*` legacy keys in `local-kv`, and inactive old bundle dirs).
   * Strictly preserves bare `mp.local` user saves, active bundle dir, and grants.
   */
  async clearRebuildableCache(input: {
    environment: string
    userId: number
    bundleCacheDir: string
    extensionId?: string
    protectedBundleDirs: ReadonlySet<string>
  }): Promise<{ clearedBytes: number; preservedSaveBytes: number; clearedApps: number }> {
    const scopeDir = normalizeUserScope(input.environment, input.userId)
    const filterExt = input.extensionId?.trim() || ''
    const before = await this.inspectStorageSummary({
      environment: input.environment,
      userId: input.userId,
      bundleCacheDir: input.bundleCacheDir,
      ...(filterExt ? { extensionId: filterExt } : {}),
    })

    const targetExts = filterExt
      ? (MINIAPP_ID_RE.test(filterExt) ? [filterExt] : [])
      : before.items.map((i) => i.extensionId)

    let clearedApps = 0
    for (const extId of targetExts) {
      this.bumpCacheEpoch(input.environment, input.userId, extId)
      const scopeKey = this.scopeKey(input.environment, input.userId, extId)
      const memCache = this.appCacheMem.get(scopeKey)
      if (memCache) memCache.clear()
      removeFileIfExistsSync(this.appCachePath(input.environment, input.userId, extId))

      // Remove ONLY __cache__:* prefixed keys from local-kv, preserving all bare user saves
      const existingLocal = this.localKVCache.get(scopeKey) ?? this.readLocalKVFromDisk(input.environment, input.userId, extId)
      let localChanged = false
      for (const k of [...existingLocal.keys()]) {
        if (k.startsWith(MINIAPP_LEGACY_CACHE_PREFIX)) {
          existingLocal.delete(k)
          localChanged = true
        }
      }
      if (localChanged) {
        this.localKVCache.set(scopeKey, existingLocal)
        if (this.persistToDisk && input.userId > 0) {
          const kvPath = this.localKVPath(input.environment, input.userId, extId)
          if (existingLocal.size === 0) {
            removeFileIfExistsSync(kvPath)
          } else {
            const obj: Record<string, string> = {}
            for (const [k, v] of existingLocal.entries()) obj[k] = v
            writeJsonAtomicSync(kvPath, obj)
          }
        }
      }
      clearedApps += 1
    }

    // Remove inactive old bundle directories for target extension(s)
    const bundlesByExt = new Map<string, Array<{ dirName: string; fullPath: string; mtimeMs: number }>>()
    try {
      const entries = await fsp.readdir(input.bundleCacheDir, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const extId = parseExtensionIdFromBundleDir(entry.name)
        if (!extId || (filterExt && extId !== filterExt)) continue
        const fullPath = path.join(input.bundleCacheDir, entry.name)
        let mtimeMs = 0
        try {
          mtimeMs = (await fsp.stat(fullPath)).mtimeMs
        } catch {
          // ignore
        }
        const list = bundlesByExt.get(extId) ?? []
        list.push({ dirName: entry.name, fullPath, mtimeMs })
        bundlesByExt.set(extId, list)
      }
    } catch {
      // ignore
    }
    const normalizedProtected = new Set<string>()
    for (const p of input.protectedBundleDirs) {
      normalizedProtected.add(p)
      normalizedProtected.add(normalizeRealPath(p))
    }
    for (const [extId, dirs] of bundlesByExt.entries()) {
      const meta = this.readResolvedCloudMeta(input.environment, input.userId, extId)
      dirs.sort((a, b) => b.mtimeMs - a.mtimeMs)
      const activeDirName = meta?.dirName && dirs.some((d) => d.dirName === meta.dirName)
        ? meta.dirName
        : dirs[0]?.dirName
      for (const d of dirs) {
        if (d.dirName === activeDirName || normalizedProtected.has(d.fullPath) || normalizedProtected.has(normalizeRealPath(d.fullPath))) continue
        try {
          await fsp.rm(d.fullPath, { recursive: true, force: true })
        } catch {
          // ignore
        }
      }
    }

    const after = await this.inspectStorageSummary({
      environment: input.environment,
      userId: input.userId,
      bundleCacheDir: input.bundleCacheDir,
      ...(filterExt ? { extensionId: filterExt } : {}),
    })
    return {
      clearedBytes: Math.max(0, before.cleanableCacheBytes - after.cleanableCacheBytes),
      preservedSaveBytes: after.protectedLocalSaveBytes,
      clearedApps,
    }
  }

  /**
   * Clears unpacked bundle files for one MiniApp (keeping grants & bare mp.local user saves intact).
   * Next open will silently re-download the package without re-consent.
   */
  async clearBundleForExtension(input: {
    environment: string
    userId: number
    bundleCacheDir: string
    extensionId: string
    protectedBundleDirs: ReadonlySet<string>
  }): Promise<{ clearedBytes: number; skippedActive: boolean }> {
    const extId = input.extensionId.trim()
    if (!MINIAPP_ID_RE.test(extId)) return { clearedBytes: 0, skippedActive: false }
    const normalizedProtected = new Set<string>()
    for (const p of input.protectedBundleDirs) {
      normalizedProtected.add(p)
      normalizedProtected.add(normalizeRealPath(p))
    }
    let clearedBytes = 0
    let skippedActive = false
    try {
      const entries = await fsp.readdir(input.bundleCacheDir, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        if (parseExtensionIdFromBundleDir(entry.name) !== extId) continue
        const fullPath = path.join(input.bundleCacheDir, entry.name)
        if (normalizedProtected.has(fullPath) || normalizedProtected.has(normalizeRealPath(fullPath))) {
          skippedActive = true
          continue
        }
        const bytes = await computeDirectoryBytes(fullPath)
        await fsp.rm(fullPath, { recursive: true, force: true })
        clearedBytes += bytes
      }
    } catch {
      // ignore
    }
    if (!skippedActive) {
      this.deleteResolvedCloudMeta(input.environment, input.userId, extId)
    }
    return { clearedBytes, skippedActive }
  }
}
