// PARITY_SPEC: docs/feature-parity/team-codex-deprecation.md (跨端对齐必读：旧版桌面端 Codex 同步已下线，安全清理旧 Hook 且严禁误伤新版采集器与外部 AI MCP)
import { randomUUID } from 'node:crypto'
import {
  type Dirent,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

export interface LegacyTeamCodexCleanupOptions {
  stateDirectory: string
  codexHome?: string
  homeDir?: string
  now?: () => number
}

export interface LegacyTeamCodexCleanupReport {
  status: 'not_needed' | 'done' | 'retry'
  hooksRemoved: number
  hooksBackupPath?: string
  scriptsRemoved: number
  hadLegacyState: boolean
  reason?: string
}

interface PersistedCleanupState {
  version: 1
  status: 'done' | 'retry'
  updatedAt: number
  hooksRemoved: number
  scriptsRemoved: number
  reason?: string
}

const MIGRATION_VERSION = 1
const MIGRATION_STATE_FILENAME = 'legacy-team-codex-cleanup.json'
const MAX_HOOKS_FILE_BYTES = 4 * 1024 * 1024
const UUID_DIR_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LEGACY_BRIDGE_PATH_RE = /(?:^|\/)team-codex(?:\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\/bridge\.py$/i
const TOP_LEVEL_MANAGED_FILES = ['bridge.py', 'active.json', 'capture-lease.json'] as const
const INSTANCE_MANAGED_FILES = ['bridge.py', 'control.json', 'claim.json'] as const

function pathExistsNoFollow(filePath: string): boolean {
  try {
    lstatSync(filePath)
    return true
  } catch {
    return false
  }
}

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, '/')
}

/**
 * Split a Codex hook command string into argv tokens without executing a shell.
 * Supports POSIX shlex.quote (`'...'`, `'"'"'`) and Windows double-quoted paths with spaces.
 */
export function splitHookCommandTokens(command: string): string[] {
  const tokens: string[] = []
  let current = ''
  let inToken = false
  let quote: "'" | '"' | null = null

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (quote === "'") {
      if (ch === "'") {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null
      } else if (ch === '\\' && i + 1 < command.length && (command[i + 1] === '"' || command[i + 1] === '\\')) {
        current += command[i + 1]!
        i++
      } else {
        current += ch
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      inToken = true
      continue
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current)
        current = ''
        inToken = false
      }
      continue
    }
    current += ch
    inToken = true
  }

  if (quote !== null) {
    // Unterminated quote: refuse to guess.
    return []
  }
  if (inToken) {
    tokens.push(current)
  }
  return tokens
}

/**
 * Strictly identify legacy `team-codex` hook commands (`bridge.py record` / `bridge.py capture ...`).
 * Explicitly excludes new AI Warroom collector (`arkme-agent-sync/collector.py`) and user custom hooks.
 */
export function isLegacyTeamCodexHookCommand(command: string, legacyDir?: string): boolean {
  if (!command || typeof command !== 'string') return false
  const lower = command.toLowerCase()
  if (lower.includes('arkme-agent-sync') || lower.includes('collector.py')) return false

  const tokens = splitHookCommandTokens(command)
  if (tokens.length < 3) return false

  const rawScript = tokens[1]!
  const subcommand = tokens[2]!
  const isValidSubcommand =
    (subcommand === 'record' && tokens.length === 3)
    || (subcommand === 'capture' && tokens.length >= 4)
  if (!isValidSubcommand) return false

  const normalizedScript = normalizeSlashes(rawScript)
  if (LEGACY_BRIDGE_PATH_RE.test(normalizedScript)) {
    return true
  }

  if (legacyDir) {
    const resolvedLegacy = normalizeSlashes(resolve(legacyDir)).replace(/\/+$/, '').toLowerCase()
    const resolvedScript = isAbsolute(rawScript)
      ? normalizeSlashes(resolve(rawScript)).toLowerCase()
      : ''
    if (resolvedScript.startsWith(`${resolvedLegacy}/`) && resolvedScript.endsWith('/bridge.py')) {
      return true
    }
  }
  return false
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function writeAtomicJson(filePath: string, value: unknown): void {
  const tmpPath = `${filePath}.${randomUUID()}.tmp`
  writeFileSync(tmpPath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
  try {
    renameSync(tmpPath, filePath)
  } catch (error) {
    try {
      unlinkSync(tmpPath)
    } catch {
      // Ignore cleanup errors for temporary file.
    }
    throw error
  }
}

function readPersistedState(statePath: string): PersistedCleanupState | undefined {
  try {
    if (!existsSync(statePath)) return undefined
    const stat = lstatSync(statePath)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65_536) return undefined
    const parsed: unknown = JSON.parse(readFileSync(statePath, 'utf8'))
    if (!isPlainObject(parsed)) return undefined
    if (parsed.version !== MIGRATION_VERSION) return undefined
    if (parsed.status !== 'done' && parsed.status !== 'retry') return undefined
    return {
      version: 1,
      status: parsed.status,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
      hooksRemoved: typeof parsed.hooksRemoved === 'number' ? parsed.hooksRemoved : 0,
      scriptsRemoved: typeof parsed.scriptsRemoved === 'number' ? parsed.scriptsRemoved : 0,
      ...(typeof parsed.reason === 'string' ? { reason: parsed.reason } : {}),
    }
  } catch {
    return undefined
  }
}

function persistState(stateDirectory: string, state: PersistedCleanupState): void {
  try {
    mkdirSync(stateDirectory, { recursive: true, mode: 0o700 })
    const statePath = join(stateDirectory, MIGRATION_STATE_FILENAME)
    if (existsSync(statePath) && lstatSync(statePath).isSymbolicLink()) return
    writeAtomicJson(statePath, state)
  } catch {
    // Cleanup state persistence failure must never crash desktop startup.
  }
}

function resolveCodexDir(options: LegacyTeamCodexCleanupOptions): string {
  if (options.codexHome !== undefined && options.codexHome.trim() !== '') {
    return options.codexHome
  }
  const envHome = process.env.CODEX_HOME?.trim()
  if (envHome) return envHome
  return join(options.homeDir ?? homedir(), '.codex')
}

function hasPendingManagedScripts(legacyDir: string): boolean {
  try {
    if (!existsSync(legacyDir) || lstatSync(legacyDir).isSymbolicLink()) return false
    for (const name of TOP_LEVEL_MANAGED_FILES) {
      const p = join(legacyDir, name)
      if (existsSync(p) && !lstatSync(p).isSymbolicLink()) return true
    }
    for (const entry of readdirSync(legacyDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || !UUID_DIR_RE.test(entry.name)) continue
      const subDir = join(legacyDir, entry.name)
      for (const name of INSTANCE_MANAGED_FILES) {
        const p = join(subDir, name)
        if (existsSync(p) && !lstatSync(p).isSymbolicLink()) return true
      }
      const inbox = join(subDir, 'inbox')
      if (existsSync(inbox) && !lstatSync(inbox).isSymbolicLink()) return true
    }
  } catch {
    return false
  }
  return false
}

function removeManagedScripts(legacyDir: string): { removed: number; failed: boolean } {
  let removed = 0
  let failed = false
  if (!existsSync(legacyDir)) return { removed, failed }
  const dirStat = lstatSync(legacyDir)
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return { removed, failed }

  for (const name of TOP_LEVEL_MANAGED_FILES) {
    const filePath = join(legacyDir, name)
    try {
      if (!existsSync(filePath)) continue
      const st = lstatSync(filePath)
      if (st.isFile() && !st.isSymbolicLink()) {
        unlinkSync(filePath)
        removed++
      }
    } catch {
      failed = true
    }
  }

  let entries: Dirent<string>[] = []
  try {
    entries = readdirSync(legacyDir, { withFileTypes: true, encoding: 'utf8' })
  } catch {
    return { removed, failed: true }
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !UUID_DIR_RE.test(entry.name)) continue
    const subDir = join(legacyDir, entry.name)
    for (const name of INSTANCE_MANAGED_FILES) {
      const filePath = join(subDir, name)
      try {
        if (!existsSync(filePath)) continue
        const st = lstatSync(filePath)
        if (st.isFile() && !st.isSymbolicLink()) {
          unlinkSync(filePath)
          removed++
        }
      } catch {
        failed = true
      }
    }
    const inboxDir = join(subDir, 'inbox')
    try {
      if (existsSync(inboxDir)) {
        const st = lstatSync(inboxDir)
        if (st.isDirectory() && !st.isSymbolicLink()) {
          rmSync(inboxDir, { recursive: true, force: false })
          removed++
        }
      }
    } catch {
      failed = true
    }
    try {
      if (readdirSync(subDir).length === 0) {
        rmdirSync(subDir)
      }
    } catch {
      // Preserve non-empty or busy directories without failing cleanup.
    }
  }

  return { removed, failed }
}

/**
 * Versioned, idempotent, retryable startup migration that removes legacy `team-codex` hooks
 * from `~/.codex/hooks.json` BEFORE cleaning managed scripts, while strictly preserving:
 * - New AI Warroom collector (`arkme-agent-sync/collector.py`) and user custom hooks
 * - External AI MCP config (`~/.codex/config.toml`)
 * - Historical `team-codex/journal.sqlite` (+ WAL/SHM) on disk (stopped, never opened or deleted)
 * - Corrupted or symlinked `hooks.json` files (fail-safe: left untouched and marked `retry`)
 */
export function runLegacyTeamCodexCleanup(options: LegacyTeamCodexCleanupOptions): LegacyTeamCodexCleanupReport {
  const now = options.now ?? Date.now
  const legacyDir = join(options.stateDirectory, 'team-codex')
  const statePath = join(options.stateDirectory, MIGRATION_STATE_FILENAME)
  const codexDir = resolveCodexDir(options)
  const hooksPath = join(codexDir, 'hooks.json')

  const legacyDirExists = pathExistsNoFollow(legacyDir)
  const hooksExists = pathExistsNoFollow(hooksPath)
  const previous = readPersistedState(statePath)

  // Fast path: already completed and neither legacy managed scripts nor bridge.py hooks reappeared.
  if (previous?.status === 'done' && !hasPendingManagedScripts(legacyDir)) {
    let hooksMayContainLegacy = false
    if (hooksExists) {
      try {
        const st = lstatSync(hooksPath)
        if (st.isFile() && !st.isSymbolicLink() && st.size <= MAX_HOOKS_FILE_BYTES) {
          hooksMayContainLegacy = readFileSync(hooksPath, 'utf8').includes('bridge.py')
        }
      } catch {
        hooksMayContainLegacy = false
      }
    }
    if (!hooksMayContainLegacy) {
      return {
        status: 'done',
        hooksRemoved: 0,
        scriptsRemoved: 0,
        hadLegacyState: legacyDirExists || previous.hooksRemoved > 0 || previous.scriptsRemoved > 0,
      }
    }
  }

  // Fresh install fast path: no legacy dir, no hooks.json, no previous state → zero disk writes.
  if (!legacyDirExists && !hooksExists && !previous) {
    return {
      status: 'not_needed',
      hooksRemoved: 0,
      scriptsRemoved: 0,
      hadLegacyState: false,
    }
  }

  let hooksRemoved = 0
  let hooksBackupPath: string | undefined

  // Step 1: Inspect and strip ONLY legacy team-codex entries from `~/.codex/hooks.json`.
  // Never delete managed scripts if hooks.json could not be verified/updated safely.
  if (hooksExists) {
    try {
      if (lstatSync(codexDir).isSymbolicLink() || lstatSync(hooksPath).isSymbolicLink()) {
        const reason = 'hooks-symlink-preserved'
        persistState(options.stateDirectory, {
          version: MIGRATION_VERSION,
          status: 'retry',
          updatedAt: now(),
          hooksRemoved: 0,
          scriptsRemoved: 0,
          reason,
        })
        return { status: 'retry', hooksRemoved: 0, scriptsRemoved: 0, hadLegacyState: legacyDirExists, reason }
      }

      const stat = lstatSync(hooksPath)
      if (!stat.isFile()) {
        const reason = 'hooks-not-regular-file'
        persistState(options.stateDirectory, {
          version: MIGRATION_VERSION,
          status: 'retry',
          updatedAt: now(),
          hooksRemoved: 0,
          scriptsRemoved: 0,
          reason,
        })
        return { status: 'retry', hooksRemoved: 0, scriptsRemoved: 0, hadLegacyState: legacyDirExists, reason }
      }

      if (stat.size > MAX_HOOKS_FILE_BYTES) {
        const reason = 'hooks-too-large-preserved'
        persistState(options.stateDirectory, {
          version: MIGRATION_VERSION,
          status: 'retry',
          updatedAt: now(),
          hooksRemoved: 0,
          scriptsRemoved: 0,
          reason,
        })
        return { status: 'retry', hooksRemoved: 0, scriptsRemoved: 0, hadLegacyState: legacyDirExists, reason }
      }

      const originalBytes = readFileSync(hooksPath)
      let parsed: unknown
      try {
        parsed = JSON.parse(originalBytes.toString('utf8'))
      } catch {
        const reason = 'hooks-invalid-json-preserved'
        persistState(options.stateDirectory, {
          version: MIGRATION_VERSION,
          status: 'retry',
          updatedAt: now(),
          hooksRemoved: 0,
          scriptsRemoved: 0,
          reason,
        })
        return { status: 'retry', hooksRemoved: 0, scriptsRemoved: 0, hadLegacyState: legacyDirExists, reason }
      }

      if (!isPlainObject(parsed)) {
        const reason = 'hooks-invalid-root-preserved'
        persistState(options.stateDirectory, {
          version: MIGRATION_VERSION,
          status: 'retry',
          updatedAt: now(),
          hooksRemoved: 0,
          scriptsRemoved: 0,
          reason,
        })
        return { status: 'retry', hooksRemoved: 0, scriptsRemoved: 0, hadLegacyState: legacyDirExists, reason }
      }

      if (parsed.hooks !== undefined) {
        if (!isPlainObject(parsed.hooks)) {
          const reason = 'hooks-invalid-map-preserved'
          persistState(options.stateDirectory, {
            version: MIGRATION_VERSION,
            status: 'retry',
            updatedAt: now(),
            hooksRemoved: 0,
            scriptsRemoved: 0,
            reason,
          })
          return { status: 'retry', hooksRemoved: 0, scriptsRemoved: 0, hadLegacyState: legacyDirExists, reason }
        }

        const nextHooks: Record<string, unknown> = {}
        for (const [eventName, groups] of Object.entries(parsed.hooks)) {
          if (!Array.isArray(groups)) {
            nextHooks[eventName] = groups
            continue
          }
          const nextGroups: unknown[] = []
          for (const group of groups) {
            if (!isPlainObject(group) || !Array.isArray(group.hooks)) {
              nextGroups.push(group)
              continue
            }
            const originalCount = group.hooks.length
            const kept = group.hooks.filter(item => {
              if (isPlainObject(item) && typeof item.command === 'string' && isLegacyTeamCodexHookCommand(item.command, legacyDir)) {
                hooksRemoved++
                return false
              }
              return true
            })
            if (kept.length === 0 && originalCount > 0) {
              // Drop group that only contained legacy team-codex hook(s).
              continue
            }
            nextGroups.push(kept.length === originalCount ? group : { ...group, hooks: kept })
          }
          if (nextGroups.length > 0 || groups.length === 0) {
            nextHooks[eventName] = nextGroups
          }
        }

        if (hooksRemoved > 0) {
          const nextConfig: Record<string, unknown> = { ...parsed, hooks: nextHooks }
          const backupPath = join(codexDir, `hooks.json.arkme-cleanup-backup-${randomUUID().replace(/-/g, '')}`)
          writeFileSync(backupPath, originalBytes, { mode: 0o600, flag: 'wx' })
          hooksBackupPath = backupPath

          // CAS guard: abort without overwriting if hooks.json changed concurrently.
          if (lstatSync(hooksPath).isSymbolicLink() || !readFileSync(hooksPath).equals(originalBytes)) {
            try {
              unlinkSync(backupPath)
            } catch {
              // Ignore backup cleanup failure on CAS abort.
            }
            const reason = 'hooks-concurrent-modification'
            persistState(options.stateDirectory, {
              version: MIGRATION_VERSION,
              status: 'retry',
              updatedAt: now(),
              hooksRemoved: 0,
              scriptsRemoved: 0,
              reason,
            })
            return {
              status: 'retry',
              hooksRemoved: 0,
              scriptsRemoved: 0,
              hadLegacyState: true,
              reason,
            }
          }

          writeAtomicJson(hooksPath, nextConfig)
        }
      }
    } catch {
      const reason = 'hooks-cleanup-io-error'
      persistState(options.stateDirectory, {
        version: MIGRATION_VERSION,
        status: 'retry',
        updatedAt: now(),
        hooksRemoved: 0,
        scriptsRemoved: 0,
        reason,
      })
      return { status: 'retry', hooksRemoved: 0, scriptsRemoved: 0, hadLegacyState: legacyDirExists, reason }
    }
  }

  // If neither legacy directory nor removed hooks existed (e.g., user only has arkme-agent-sync hooks.json),
  // stay clean without writing any migration marker file.
  if (!legacyDirExists && hooksRemoved === 0 && !previous) {
    return {
      status: 'not_needed',
      hooksRemoved: 0,
      scriptsRemoved: 0,
      hadLegacyState: false,
    }
  }

  // Step 2: Only after hooks.json is verified clean, remove legacy managed scripts & lock/spool artifacts.
  // Keep journal.sqlite (+ WAL/SHM) untouched on disk.
  const scriptResult = removeManagedScripts(legacyDir)
  const finalStatus: 'done' | 'retry' = scriptResult.failed ? 'retry' : 'done'
  persistState(options.stateDirectory, {
    version: MIGRATION_VERSION,
    status: finalStatus,
    updatedAt: now(),
    hooksRemoved,
    scriptsRemoved: scriptResult.removed,
    ...(scriptResult.failed ? { reason: 'managed-script-removal-partial' } : {}),
  })

  return {
    status: finalStatus,
    hooksRemoved,
    ...(hooksBackupPath ? { hooksBackupPath } : {}),
    scriptsRemoved: scriptResult.removed,
    hadLegacyState: legacyDirExists || hooksRemoved > 0,
    ...(scriptResult.failed ? { reason: 'managed-script-removal-partial' } : {}),
  }
}
