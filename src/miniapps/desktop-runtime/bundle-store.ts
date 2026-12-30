import { createPublicKey, randomBytes, verify as verifySignature } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readdirSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import path from 'node:path'
import {
  inflateRawSync,
} from 'node:zlib'
import {
  ARKME_MINIAPP_FORMAT,
  type MiniAppTrustTier,
} from '../types.js'
import {
  DEFAULT_CACHE_MAX_BYTES,
  DEFAULT_CACHE_MAX_ENTRIES,
  isValidSystemMiniAppId,
  MAX_ZIP_EXTRACTED_BYTES,
  MAX_ZIP_FILES,
  MINIAPP_ID_RE,
  SHA256_RE,
  SYSTEM_SLUG_RE,
} from './types.js'

export { DEFAULT_CACHE_MAX_BYTES, DEFAULT_CACHE_MAX_ENTRIES }

/** Strict allowlist matching only cloud/system unpacked bundle directories created in `cacheDir`. */
export const CACHE_BUNDLE_DIR_RE = /^(?:mp-[0-9a-f]{32}|sys-[a-z0-9][a-z0-9_-]{1,63}(?:-mp-[0-9a-f]{32})?)-[0-9A-Za-z._-]+-[a-f0-9]{12}$/
export const CACHE_VERSION_RE = /^[0-9A-Za-z._-]+$/
export const CACHE_OWNER_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/

/**
 * Resolves the host-isolated directory for unpacked reclaimable cloud/system bundles.
 * Keeps `grants-v1.json` in `cacheDir` while preventing separate host processes
 * (e.g. `standalone-core` and `dsh-plugin`) from evicting each other's active bundles.
 */
export function resolveBundleCacheDir(cacheDir: string, cacheOwner?: string): string {
  const baseDir = path.resolve(cacheDir)
  if (cacheOwner === undefined) return baseDir
  const owner = cacheOwner.trim()
  if (!CACHE_OWNER_RE.test(owner)) {
    throw new Error(`无效的小程序缓存宿主标识：${cacheOwner}`)
  }
  const resolved = path.resolve(baseDir, `bundles-${owner}`)
  if (path.dirname(resolved) !== baseDir) {
    throw new Error(`小程序缓存宿主目录越界：${cacheOwner}`)
  }
  return resolved
}

export interface BundleCacheOwnerLease {
  cacheDir: string
  owner?: string
  bundleCacheDir: string
  isEphemeral: boolean
  liveLeasePath?: string
  release: () => void
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM'
  }
}

/**
 * Acquires ownership of `<cacheDir>/bundles-<cacheOwner>` via a race-free Dekker
 * filesystem barrier using globally unique per-instance `.live-<owner>-<pid>-<token>` lease files.
 *
 * Correctness proof:
 * 1. Every instance exclusively creates (`wx`) its own unique `.live-<owner>-<pid>-<token>` BEFORE
 *    listing `.live-<owner>-*` entries (write-before-scan barrier).
 * 2. No instance ever unlinks another live instance's lease file; only `ESRCH`-confirmed dead
 *    unique files are unlinked (concurrent dead-file unlinks safely race to `ENOENT`).
 * 3. If ANY other live (or unparseable) `.live-<owner>-*` exists, this instance falls back to an
 *    isolated `bundles-<owner>-ephemeral-<pid>-<token>` directory. Thus two live instances can
 *    never simultaneously select the canonical `bundles-<owner>` directory.
 */
export function acquireBundleCacheOwner(cacheDir: string, cacheOwner?: string): BundleCacheOwnerLease {
  const baseDir = path.resolve(cacheDir)
  if (cacheOwner === undefined) {
    return { cacheDir: baseDir, bundleCacheDir: baseDir, isEphemeral: false, release: () => {} }
  }
  const owner = cacheOwner.trim()
  if (!CACHE_OWNER_RE.test(owner)) {
    throw new Error(`无效的小程序缓存宿主标识：${cacheOwner}`)
  }
  const canonicalDir = path.resolve(baseDir, `bundles-${owner}`)
  if (path.dirname(canonicalDir) !== baseDir) {
    throw new Error(`小程序缓存宿主目录越界：${cacheOwner}`)
  }

  const token = randomBytes(8).toString('hex')
  const livePrefix = `.live-${owner}-`
  const liveFileName = `${livePrefix}${process.pid}-${token}`
  const liveLeasePath = path.join(baseDir, liveFileName)
  const liveEntryRe = new RegExp(`^\\.live-${escapeRegExp(owner)}-([1-9][0-9]*)-([a-f0-9]+)$`)
  const payload = JSON.stringify({ pid: process.pid, token, startedAt: Date.now() })

  let leaseCreated = false
  let hasOtherLive = false
  try {
    mkdirSync(baseDir, { recursive: true })
    let fd: number | undefined
    try {
      fd = openSync(liveLeasePath, 'wx', 0o600)
      writeFileSync(fd, payload, 'utf8')
      leaseCreated = true
    } finally {
      if (fd !== undefined) {
        try { closeSync(fd) } catch { /* ignore */ }
      }
    }
    // Dekker barrier: strictly after publishing our own unique `.live-*` file, scan all peers.
    const entries = readdirSync(baseDir)
    for (const name of entries) {
      if (!name.startsWith(livePrefix) || name === liveFileName) continue
      const match = liveEntryRe.exec(name)
      if (!match) {
        hasOtherLive = true
        continue
      }
      const peerPid = Number(match[1])
      if (Number.isSafeInteger(peerPid) && peerPid > 0 && !isProcessAlive(peerPid)) {
        // Safe: unique `<pid>-<token>` filename guarantees we never unlink a newly created live peer.
        try { unlinkSync(path.join(baseDir, name)) } catch { /* ENOENT from concurrent reaper is harmless */ }
      } else {
        hasOtherLive = true
      }
    }
  } catch {
    hasOtherLive = true
  }

  const isEphemeral = !leaseCreated || hasOtherLive
  const bundleCacheDir = isEphemeral
    ? path.resolve(baseDir, `bundles-${owner}-ephemeral-${process.pid}-${token}`)
    : canonicalDir

  let released = false
  const release = (): void => {
    if (released) return
    released = true
    process.off('exit', release)
    if (isEphemeral) {
      // Remove our own ephemeral dir BEFORE dropping our unique live lease file.
      try { rmSync(bundleCacheDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
    if (leaseCreated) {
      try { unlinkSync(liveLeasePath) } catch { /* ignore */ }
    }
  }
  process.once('exit', release)
  return {
    cacheDir: baseDir,
    owner,
    bundleCacheDir,
    isEphemeral,
    ...(leaseCreated ? { liveLeasePath } : {}),
    release,
  }
}

async function sweepDeadEphemeralOwnerDirs(
  parentCacheDir: string,
  owner: string,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return
  let realParent: string
  try {
    realParent = await fsp.realpath(parentCacheDir)
  } catch {
    return
  }
  const parentPrefix = `${realParent}${path.sep}`
  let entries: import('node:fs').Dirent[]
  try {
    entries = await fsp.readdir(realParent, { withFileTypes: true })
  } catch {
    return
  }
  const livePrefix = `.live-${owner}-`
  const liveEntryRe = new RegExp(`^\\.live-${escapeRegExp(owner)}-([1-9][0-9]*)-([a-f0-9]+)$`)
  const ephemeralRe = new RegExp(`^bundles-${escapeRegExp(owner)}-ephemeral-([1-9][0-9]*)-([a-f0-9]+)$`)
  const activeKeys = new Set<string>()
  const leftoverTrash: string[] = []
  const deadEphemeral: string[] = []

  for (const entry of entries) {
    if (signal?.aborted) return
    if (entry.name.startsWith(livePrefix)) {
      const m = liveEntryRe.exec(entry.name)
      if (m) activeKeys.add(`${m[1]}-${m[2]}`)
      continue
    }
    if (entry.name.startsWith('.evict-')) {
      const trashPath = path.resolve(realParent, entry.name)
      if (trashPath.startsWith(parentPrefix) && path.dirname(trashPath) === realParent) {
        try {
          const st = await fsp.lstat(trashPath)
          if (st.isDirectory() && !st.isSymbolicLink()) {
            const realTrash = await fsp.realpath(trashPath)
            if (realTrash.startsWith(parentPrefix) && path.dirname(realTrash) === realParent) {
              leftoverTrash.push(realTrash)
            }
          }
        } catch { /* ignore */ }
      }
      continue
    }
    const em = ephemeralRe.exec(entry.name)
    if (!em) continue
    const epPid = Number(em[1])
    const epKey = `${em[1]}-${em[2]}`
    if (activeKeys.has(epKey) || (Number.isSafeInteger(epPid) && epPid > 0 && isProcessAlive(epPid))) {
      continue
    }
    const candidate = path.resolve(realParent, entry.name)
    if (!candidate.startsWith(parentPrefix) || path.dirname(candidate) !== realParent) continue
    deadEphemeral.push(candidate)
  }

  for (const candidate of deadEphemeral) {
    if (signal?.aborted) return
    // Re-check key after collecting all `.live-*` entries (order-independent across readdir).
    const baseName = path.basename(candidate)
    const em = ephemeralRe.exec(baseName)
    if (!em) continue
    const epPid = Number(em[1])
    const epKey = `${em[1]}-${em[2]}`
    if (activeKeys.has(epKey) || (Number.isSafeInteger(epPid) && epPid > 0 && isProcessAlive(epPid))) {
      continue
    }
    try {
      const st = await fsp.lstat(candidate)
      if (!st.isDirectory() || st.isSymbolicLink()) continue
      const realEp = await fsp.realpath(candidate)
      if (!realEp.startsWith(parentPrefix) || path.dirname(realEp) !== realParent) continue
      if (signal?.aborted) return
      const trashPath = path.join(realParent, `.evict-${randomBytes(6).toString('hex')}`)
      await fsp.rename(realEp, trashPath)
      leftoverTrash.push(trashPath)
    } catch {
      // Best-effort cleanup of dead sibling ephemeral directory.
    }
  }

  for (const trashPath of leftoverTrash) {
    if (signal?.aborted) return
    try {
      await fsp.rm(trashPath, { recursive: true, force: true })
    } catch {
      // Leftover `.evict-*` dir will be swept on the next GC run.
    }
  }
}

export function resolveCacheExtractDir(cacheDir: string, dirName: string): string {
  const baseDir = path.resolve(cacheDir)
  if (!CACHE_BUNDLE_DIR_RE.test(dirName) || dirName === '.' || dirName === '..') {
    throw new Error(`无效的小程序缓存目录名：${dirName}`)
  }
  const resolved = path.resolve(baseDir, dirName)
  if (path.dirname(resolved) !== baseDir || path.basename(resolved) !== dirName) {
    throw new Error(`小程序缓存目录越界：${dirName}`)
  }
  return resolved
}

export async function touchCacheDirectoryAsync(dirPath: string): Promise<void> {
  const now = new Date()
  try {
    await fsp.utimes(dirPath, now, now)
  } catch {
    // Best-effort LRU recency update; never fail openCloud on read-only/transient FS errors.
  }
}

async function computeDirectorySizeBytes(rootDir: string, signal?: AbortSignal): Promise<number> {
  let total = 0
  const stack: string[] = [rootDir]
  while (stack.length > 0) {
    if (signal?.aborted) return total
    const current = stack.pop()!
    let entries: import('node:fs').Dirent[]
    try {
      entries = await fsp.readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (signal?.aborted) return total
      const childPath = path.join(current, entry.name)
      try {
        const stat = await fsp.lstat(childPath)
        if (stat.isSymbolicLink()) continue
        if (stat.isDirectory()) {
          stack.push(childPath)
        } else if (stat.isFile()) {
          total += stat.size
        }
      } catch {
        // Entry disappeared mid-scan; ignore.
      }
    }
  }
  return total
}

async function normalizeProtectedDirSet(protectedDirs: Iterable<string>): Promise<Set<string>> {
  const normalized = new Set<string>()
  for (const dir of protectedDirs) {
    const trimmed = dir.trim()
    if (!trimmed) continue
    const resolved = path.resolve(trimmed)
    normalized.add(resolved)
    try {
      normalized.add(await fsp.realpath(resolved))
    } catch {
      // Directory may not exist yet while extraction is starting; keep resolved path protected.
    }
  }
  return normalized
}

export interface PruneCacheDirectoriesResult {
  removed: string[]
  remainingEntries: number
  remainingBytes: number
  deferredDueToProtection: boolean
  aborted: boolean
}

/**
 * Quota-based LRU garbage collector for unpacked cloud/system MiniApp directories inside `cacheDir`.
 *
 * Safety invariants:
 * - Never touches non-directories (e.g. `grants-v1.json`, `.tmp`) or symlinks.
 * - Never deletes directories outside `CACHE_BUNDLE_DIR_RE` (protects staging/user subdirs).
 * - Never follows symlinks or deletes paths outside `realpath(cacheDir)`.
 * - Serializes deletion with `withEntryLock` (shared with extraction/open) and re-checks live protection
 *   set inside the lock right before `rm` to eliminate TOCTOU races.
 * - Cooperatively aborts when `signal` fires so shutdown never waits unboundedly on GC.
 */
export async function pruneCacheDirectories(options: {
  cacheDir: string
  parentCacheDir?: string
  cacheOwner?: string
  isCanonicalOwner?: boolean
  maxEntries?: number
  maxBytes?: number
  getProtectedDirs: () => Iterable<string>
  withEntryLock?: <T>(entryPath: string, work: () => Promise<T>) => Promise<T>
  trackDirMutation?: <T>(work: () => Promise<T>) => Promise<T>
  signal?: AbortSignal
}): Promise<PruneCacheDirectoriesResult> {
  const maxEntries = Math.max(0, Math.trunc(options.maxEntries ?? DEFAULT_CACHE_MAX_ENTRIES))
  const maxBytes = Math.max(0, Math.trunc(options.maxBytes ?? DEFAULT_CACHE_MAX_BYTES))
  const signal = options.signal
  if (signal?.aborted) {
    return { removed: [], remainingEntries: 0, remainingBytes: 0, deferredDueToProtection: false, aborted: true }
  }
  if (options.isCanonicalOwner && options.parentCacheDir && options.cacheOwner) {
    await sweepDeadEphemeralOwnerDirs(options.parentCacheDir, options.cacheOwner, signal)
    if (signal?.aborted) {
      return { removed: [], remainingEntries: 0, remainingBytes: 0, deferredDueToProtection: false, aborted: true }
    }
  }
  let baseDir: string
  try {
    baseDir = await fsp.realpath(options.cacheDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { removed: [], remainingEntries: 0, remainingBytes: 0, deferredDueToProtection: false, aborted: false }
    }
    throw error
  }
  if (signal?.aborted) {
    return { removed: [], remainingEntries: 0, remainingBytes: 0, deferredDueToProtection: false, aborted: true }
  }
  const basePrefix = `${baseDir}${path.sep}`
  let entries: import('node:fs').Dirent[]
  try {
    entries = await fsp.readdir(baseDir, { withFileTypes: true })
  } catch {
    return { removed: [], remainingEntries: 0, remainingBytes: 0, deferredDueToProtection: false, aborted: false }
  }

  interface CandidateEntry {
    name: string
    resolvedPath: string
    realPath: string
    mtimeMs: number
    sizeBytes: number
  }
  const managed: CandidateEntry[] = []
  const leftoverTrashPaths: string[] = []
  for (const entry of entries) {
    if (signal?.aborted) {
      return { removed: [], remainingEntries: managed.length, remainingBytes: managed.reduce((s, i) => s + i.sizeBytes, 0), deferredDueToProtection: false, aborted: true }
    }
    if (entry.name.startsWith('.evict-')) {
      const trashCandidate = path.resolve(baseDir, entry.name)
      if (!trashCandidate.startsWith(basePrefix) || path.dirname(trashCandidate) !== baseDir) continue
      try {
        const tStat = await fsp.lstat(trashCandidate)
        if (tStat.isDirectory() && !tStat.isSymbolicLink()) {
          const tReal = await fsp.realpath(trashCandidate)
          if (tReal.startsWith(basePrefix) && path.dirname(tReal) === baseDir) {
            leftoverTrashPaths.push(tReal)
          }
        }
      } catch {
        // Trash entry disappeared; ignore.
      }
      continue
    }
    if (!CACHE_BUNDLE_DIR_RE.test(entry.name)) continue
    const resolvedPath = path.resolve(baseDir, entry.name)
    if (!resolvedPath.startsWith(basePrefix) || path.dirname(resolvedPath) !== baseDir) continue
    let stat: import('node:fs').Stats
    try {
      stat = await fsp.lstat(resolvedPath)
    } catch {
      continue
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) continue
    let realPath: string
    try {
      realPath = await fsp.realpath(resolvedPath)
    } catch {
      continue
    }
    if (!realPath.startsWith(basePrefix) || path.dirname(realPath) !== baseDir) continue
    const sizeBytes = await computeDirectorySizeBytes(realPath, signal)
    if (signal?.aborted) {
      return { removed: [], remainingEntries: managed.length, remainingBytes: managed.reduce((s, i) => s + i.sizeBytes, 0), deferredDueToProtection: false, aborted: true }
    }
    managed.push({
      name: entry.name,
      resolvedPath,
      realPath,
      mtimeMs: stat.mtimeMs,
      sizeBytes,
    })
  }

  for (const trashPath of leftoverTrashPaths) {
    if (signal?.aborted) {
      return { removed: [], remainingEntries: managed.length, remainingBytes: managed.reduce((s, i) => s + i.sizeBytes, 0), deferredDueToProtection: false, aborted: true }
    }
    try {
      await fsp.rm(trashPath, { recursive: true, force: true })
    } catch {
      // Retry on the next GC sweep.
    }
  }

  let remainingEntries = managed.length
  let remainingBytes = managed.reduce((sum, item) => sum + item.sizeBytes, 0)
  if (remainingEntries <= maxEntries && remainingBytes <= maxBytes) {
    return { removed: [], remainingEntries, remainingBytes, deferredDueToProtection: false, aborted: false }
  }

  const protectedSnapshot = await normalizeProtectedDirSet(options.getProtectedDirs())
  const evictable: CandidateEntry[] = []
  let skippedDueToProtection = false
  for (const item of managed) {
    if (protectedSnapshot.has(item.resolvedPath) || protectedSnapshot.has(item.realPath)) {
      skippedDueToProtection = true
    } else {
      evictable.push(item)
    }
  }
  evictable.sort((a, b) => (a.mtimeMs !== b.mtimeMs ? a.mtimeMs - b.mtimeMs : a.name.localeCompare(b.name)))

  const runWithLock = options.withEntryLock ?? (async <T>(_p: string, work: () => Promise<T>) => await work())
  const trackMutation = options.trackDirMutation ?? (async <T>(work: () => Promise<T>) => await work())
  const removed: string[] = []
  const pendingTrashPaths: string[] = []
  let aborted = false
  for (const candidate of evictable) {
    if (signal?.aborted) {
      aborted = true
      break
    }
    if (remainingEntries <= maxEntries && remainingBytes <= maxBytes) break
    let movedTrashPath: string | undefined
    try {
      await trackMutation(async () => await runWithLock(candidate.resolvedPath, async () => {
        if (signal?.aborted) {
          aborted = true
          return
        }
        // Re-check live protection set inside the per-entry lock right before removal.
        const liveProtected = await normalizeProtectedDirSet(options.getProtectedDirs())
        if (liveProtected.has(candidate.resolvedPath) || liveProtected.has(candidate.realPath)) {
          skippedDueToProtection = true
          return
        }
        const checkStat = await fsp.lstat(candidate.resolvedPath)
        if (!checkStat.isDirectory() || checkStat.isSymbolicLink()) return
        const checkReal = await fsp.realpath(candidate.resolvedPath)
        if (!checkReal.startsWith(basePrefix) || path.dirname(checkReal) !== baseDir) return
        if (signal?.aborted) {
          aborted = true
          return
        }
        // Atomically move out of bundle namespace before recursive delete so crashes never leave partial 404 bundles.
        const trashPath = path.join(baseDir, `.evict-${randomBytes(6).toString('hex')}`)
        await fsp.rename(checkReal, trashPath)
        movedTrashPath = trashPath
        removed.push(candidate.name)
        remainingEntries -= 1
        remainingBytes = Math.max(0, remainingBytes - candidate.sizeBytes)
      }))
    } catch {
      // Best-effort removal; keep quota accounting accurate and continue with older candidates.
    }
    if (movedTrashPath) {
      pendingTrashPaths.push(movedTrashPath)
    }
  }
  for (const trashPath of pendingTrashPaths) {
    if (signal?.aborted) {
      aborted = true
      break
    }
    try {
      await fsp.rm(trashPath, { recursive: true, force: true })
    } catch {
      // Leftover `.evict-*` dir will be swept on the next GC run.
    }
  }
  const stillOverQuota = remainingEntries > maxEntries || remainingBytes > maxBytes
  return {
    removed,
    remainingEntries,
    remainingBytes,
    deferredDueToProtection: !aborted && skippedDueToProtection && stillOverQuota,
    aborted,
  }
}

export function sanitizeRelativeEntryPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (normalized === '' || normalized.includes('\0') || normalized.startsWith('/')) {
    throw new Error(`非法包内路径: ${rawPath}`)
  }
  const parts = normalized.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) {
    throw new Error(`非法包内路径穿越: ${rawPath}`)
  }
  return normalized
}

export function parseTrustedKeys(input: string | Readonly<Record<string, string>> | undefined): ReadonlyMap<string, string> {
  const out = new Map<string, string>()
  if (!input) return out
  let obj: Record<string, unknown>
  if (typeof input === 'string') {
    if (input.trim() === '') return out
    const parsed = JSON.parse(input) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out
    obj = parsed as Record<string, unknown>
  } else {
    obj = input as Record<string, unknown>
  }
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && v.trim() !== '') {
      out.set(k.trim(), v.trim())
    }
  }
  return out
}

export function decodeEd25519PublicKey(value: string) {
  if (value.includes('BEGIN PUBLIC KEY')) return createPublicKey(value)
  const decoded = Buffer.from(value, 'base64')
  if (decoded.byteLength === 32) {
    return createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: decoded.toString('base64url') },
      format: 'jwk',
    })
  }
  return createPublicKey({ key: decoded, format: 'der', type: 'spki' })
}

/**
 * Verifies Contract v4 Ed25519 signature for `arkme-miniapp` cloud packages,
 * matching iOS `MiniAppSignatureVerifier` and `jotmo-extension-publish` signer
 * (including `trust_tier` / `system_slug` Go `omitempty` canonical fields).
 */
export function verifyMiniAppResolutionSignature(
  resolution: {
    extension_id: string
    version: string
    execution_model?: string
    artifact_sha256: string
    manifest_sha256: string
    published_at: number
    signing_key_id: string
    signature: string
    trust_tier?: string
    system_slug?: string
  },
  trustedKeys: ReadonlyMap<string, string>,
  keyRings?: {
    systemKeys?: ReadonlyMap<string, string>
    officialKeys?: ReadonlyMap<string, string>
  },
): { trustTier: 'community' | 'official' | 'system'; systemSlug?: string } {
  const rawTrustTier = typeof resolution.trust_tier === 'string' ? resolution.trust_tier.trim() : ''
  const rawSystemSlug = typeof resolution.system_slug === 'string' ? resolution.system_slug.trim() : ''
  if (rawTrustTier === 'system' && rawSystemSlug === '') {
    throw new Error('系统小程序签名信封缺少 system_slug')
  }
  const isSystemEnvelope = rawTrustTier === 'system' && rawSystemSlug !== ''
  const isOfficialEnvelope = !isSystemEnvelope && rawTrustTier === 'official'
  const isValidExtensionId = isSystemEnvelope
    ? isValidSystemMiniAppId(resolution.extension_id, rawSystemSlug)
    : MINIAPP_ID_RE.test(resolution.extension_id)
  if (
    !isValidExtensionId ||
    resolution.version.trim() === '' ||
    !SHA256_RE.test(resolution.artifact_sha256) ||
    !SHA256_RE.test(resolution.manifest_sha256) ||
    !Number.isSafeInteger(resolution.published_at) ||
    resolution.published_at <= 0 ||
    resolution.signing_key_id.trim() === '' ||
    resolution.signature.trim() === ''
  ) {
    throw new Error('小程序签名信封字段不完整或格式无效')
  }
  const rawExecutionModel = typeof resolution.execution_model === 'string' && resolution.execution_model.trim() !== ''
    ? resolution.execution_model.trim()
    : 'arkme-miniapp-webview'
  if (rawExecutionModel === 'arkme-system-online-web' && !isSystemEnvelope) {
    throw new Error('仅官方系统小程序允许使用 arkme-system-online-web 执行模型')
  }
  if (rawExecutionModel !== 'arkme-miniapp-webview' && rawExecutionModel !== 'arkme-system-online-web') {
    throw new Error(`不支持的小程序执行模型：${rawExecutionModel}`)
  }

  // Strict 3-way trust-tier ring isolation (parity with iOS MiniAppSignatureVerifier.verify):
  // - `official`: strictly `officialKeys` only (NEVER falls back to community `trustedKeys`).
  // - `system`: `systemKeys` first, then server-owned `trustedKeys` for promoted official-team
  //   system packages (e.g. live PROD account-devices / contacts signed by prod-ed25519-20260819-1;
  //   only jotmo-extension-publish holds the private key and only signs trust_tier="system" for DB system apps,
  //   and PROD never includes TEST keys).
  // - community: strictly `trustedKeys` only (NEVER `systemKeys` or `officialKeys`).
  const keyMaterial = isSystemEnvelope
    ? (keyRings?.systemKeys?.get(resolution.signing_key_id) ?? trustedKeys.get(resolution.signing_key_id))
    : isOfficialEnvelope
      ? keyRings?.officialKeys?.get(resolution.signing_key_id)
      : trustedKeys.get(resolution.signing_key_id)
  if (!keyMaterial) {
    throw new Error(`不信任的小程序签名密钥：${resolution.signing_key_id}`)
  }
  const canonicalPayload: Record<string, unknown> = {
    format_version: 4,
    artifact_kind: ARKME_MINIAPP_FORMAT,
    extension_id: resolution.extension_id,
    version: resolution.version,
    execution_model: rawExecutionModel,
    artifact_sha256: resolution.artifact_sha256,
    manifest_sha256: resolution.manifest_sha256,
    published_at: resolution.published_at,
    signing_key_id: resolution.signing_key_id,
    ...(isSystemEnvelope ? { trust_tier: 'system', system_slug: rawSystemSlug } : {}),
    ...(isOfficialEnvelope ? { trust_tier: 'official' } : {}),
  }
  const canonical = JSON.stringify(canonicalPayload)
  let valid = false
  try {
    valid = verifySignature(
      null,
      Buffer.from(canonical, 'utf8'),
      decodeEd25519PublicKey(keyMaterial),
      Buffer.from(resolution.signature, 'base64'),
    )
  } catch {
    valid = false
  }
  if (!valid) {
    throw new Error('小程序安装包 Ed25519 签名校验失败')
  }
  if (isSystemEnvelope) {
    return { trustTier: 'system', systemSlug: rawSystemSlug }
  }
  if (isOfficialEnvelope) {
    return { trustTier: 'official' }
  }
  return { trustTier: 'community' }
}

/**
 * Pure Node.js safe ZIP extractor (STORED + DEFLATED) with zip-slip, symlink,
 * file-count, and uncompressed-size limits.
 */
export function extractMiniAppZipSafely(zipBuffer: Buffer, destDir: string): string[] {
  let eocdOffset = -1
  const minOffset = Math.max(0, zipBuffer.length - 65557)
  for (let i = zipBuffer.length - 22; i >= minOffset; i -= 1) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    throw new Error('小程序安装包 ZIP 格式无效（缺少 EOCD 记录）')
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10)
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16)
  if (totalEntries > MAX_ZIP_FILES) {
    throw new Error(`小程序安装包文件数超限: ${totalEntries} > ${MAX_ZIP_FILES}`)
  }

  mkdirSync(destDir, { recursive: true })
  const realDest = realpathSync(destDir)
  const extracted: string[] = []
  let totalBytes = 0
  let cursor = cdOffset

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > zipBuffer.length || zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('小程序安装包中央目录损坏')
    }
    const method = zipBuffer.readUInt16LE(cursor + 10)
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20)
    const nameLen = zipBuffer.readUInt16LE(cursor + 28)
    const extraLen = zipBuffer.readUInt16LE(cursor + 30)
    const commentLen = zipBuffer.readUInt16LE(cursor + 32)
    const externalAttr = zipBuffer.readUInt32LE(cursor + 38)
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42)
    const rawName = zipBuffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8')
    cursor += 46 + nameLen + extraLen + commentLen

    const unixMode = (externalAttr >>> 16) & 0o170000
    if (unixMode === 0o120000) {
      throw new Error(`小程序安装包禁止包含符号链接: ${rawName}`)
    }
    if (rawName.endsWith('/')) continue

    const relPath = sanitizeRelativeEntryPath(rawName)
    if (localHeaderOffset + 30 > zipBuffer.length || zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`小程序安装包本地文件头损坏: ${relPath}`)
    }
    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const compressed = zipBuffer.subarray(dataStart, dataStart + compressedSize)

    let content: Buffer
    if (method === 0) {
      content = compressed
    } else if (method === 8) {
      content = inflateRawSync(compressed)
    } else {
      throw new Error(`不支持的 ZIP 压缩方式 (${method}): ${relPath}`)
    }

    totalBytes += content.byteLength
    if (totalBytes > MAX_ZIP_EXTRACTED_BYTES) {
      throw new Error(`小程序解压总大小超限 (> ${MAX_ZIP_EXTRACTED_BYTES} bytes)`)
    }

    const outPath = path.resolve(realDest, relPath)
    const relCheck = path.relative(realDest, outPath)
    if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
      throw new Error(`小程序安装包路径越界: ${rawName}`)
    }
    mkdirSync(path.dirname(outPath), { recursive: true })
    writeFileSync(outPath, content)
    extracted.push(relPath)
  }

  return extracted
}
