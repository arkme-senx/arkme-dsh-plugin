// PARITY_SPEC: docs/feature-parity/team-codex-deprecation.md (跨端对齐必读：旧版桌面端 Codex 同步已下线，安全清理旧 Hook 且严禁误伤新版采集器与外部 AI MCP)
import { createHash, randomUUID } from 'node:crypto'
import {
  type Dirent,
  type Stats,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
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
  /** Optional deterministic test hook invoked right before final atomic rename of `hooks.json`. */
  onBeforeHooksCommit?: () => void
  /** Optional deterministic test hook invoked right before deleting managed scripts. */
  onBeforeScriptsRemove?: () => void
  /** Optional deterministic test hook invoked immediately before cleaning each audited UUID instance. */
  onBeforeInstanceRemove?: (instanceId: string) => void
  /** Optional deterministic test hook invoked between capturing v1 claim approvals and auditing bindings. */
  onAfterV1ApprovalCapture?: () => void
}

export interface LegacyTeamCodexCleanupReport {
  status: 'not_needed' | 'done' | 'retry'
  hooksRemoved: number
  hooksBackupPath?: string
  scriptsRemoved: number
  hadLegacyState: boolean
  reason?: string
}

interface PersistedV1ClaimApproval {
  homeKey: string
  instanceId: string
  claimSha256: string
}

interface PersistedCleanupState {
  version: 1
  status: 'done' | 'retry'
  updatedAt: number
  hooksRemoved: number
  scriptsRemoved: number
  /** Ephemeral instance-and-claim-bound retry approvals; never persisted once status reaches `done`. */
  pendingV1Claims?: PersistedV1ClaimApproval[]
  reason?: string
}

type PathInspection =
  | { state: 'missing' }
  | { state: 'exists'; stat: Stats }
  | { state: 'error'; code: string }

type LegacyHookMatch =
  | { kind: 'v1_root' }
  | { kind: 'v1_instance'; instanceId: string }
  | { kind: 'v2'; instanceId: string; homeKey: string }

interface InstanceBindingAudit {
  coveredInstanceIds: Set<string>
  uncoveredInstanceIds: Set<string>
  hasUnreadableClaim: boolean
  /** Exact snapshot of every UUID directory and its claim.json bytes (or null if absent) for pre-delete CAS verification. */
  instanceClaimSnapshots: Map<string, Buffer | null>
}

const MIGRATION_VERSION = 1
const MIGRATION_STATE_FILENAME = 'legacy-team-codex-cleanup.json'
const MAX_HOOKS_FILE_BYTES = 4 * 1024 * 1024
const MAX_COMMAND_LENGTH = 16_384
const MAX_CLAIM_FILE_BYTES = 65_536
const UUID_DIR_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const V1_SESSION_ID_RE = /^[A-Za-z0-9_-]{8,160}$/
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i
const PYTHON_EXECUTABLE_RE = /^(?:python(?:\d+(?:\.\d+)*)?|pythonw(?:\d+(?:\.\d+)*)?|py(?:\d+(?:\.\d+)*)?)(?:\.exe)?$/i
const WINDOWS_ABS_RE = /^[a-zA-Z]:[\\/]/
const LEGACY_BRIDGE_PATH_RE = /(?:^|\/)team-codex(?:\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?\/bridge\.py$/i
const TOP_LEVEL_MANAGED_FILES = ['bridge.py', 'active.json', 'capture-lease.json'] as const
const INSTANCE_MANAGED_FILES = ['bridge.py', 'control.json', 'claim.json'] as const

function sha256Buffer(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function stripTrailingSeparators(rawPath: string): string {
  if (rawPath === '') return rawPath
  if (/^[a-zA-Z]:[\\/]+$/.test(rawPath)) {
    return `${rawPath.slice(0, 2)}${rawPath[2]}`
  }
  const stripped = rawPath.replace(/[\\/]+$/, '')
  return stripped === '' ? '/' : stripped
}

function inspectPathNoFollow(filePath: string): PathInspection {
  const target = stripTrailingSeparators(filePath)
  try {
    return { state: 'exists', stat: lstatSync(target) }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ENOENT') {
      return { state: 'missing' }
    }
    return { state: 'error', code: typeof code === 'string' ? code : 'UNKNOWN' }
  }
}

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, '/')
}

function isAbsoluteScriptPath(rawPath: string): boolean {
  return isAbsolute(rawPath) || WINDOWS_ABS_RE.test(rawPath)
}

function isCaseInsensitivePath(samplePath: string): boolean {
  return process.platform === 'win32' || WINDOWS_ABS_RE.test(samplePath)
}

function isPythonExecutableToken(token: string): boolean {
  if (!token) return false
  const normalized = normalizeSlashes(token)
  const base = normalized.split('/').pop() ?? ''
  return PYTHON_EXECUTABLE_RE.test(base)
}

function expandHomePrefix(rawPath: string, baseHomeDir: string): string {
  if (rawPath === '~') return baseHomeDir
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return join(baseHomeDir, rawPath.slice(2))
  }
  return rawPath
}

function safeUnlink(filePath: string): void {
  try {
    unlinkSync(filePath)
  } catch {
    // Ignore cleanup errors for temporary or already-removed files.
  }
}

/**
 * Split a Codex hook command string into argv tokens without executing a shell.
 * Supports POSIX shlex.quote (`'...'`, `'"'"'`) and Windows double-quoted paths with spaces.
 * Rejects unquoted shell control operators AND double-quoted POSIX expansion (`$`, backticks).
 */
export function splitHookCommandTokens(command: string): string[] {
  if (!command || command.length > MAX_COMMAND_LENGTH) return []
  const tokens: string[] = []
  let current = ''
  let inToken = false
  let quote: "'" | '"' | null = null

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (quote === "'") {
      if (ch === '\r' || ch === '\n') return []
      if (ch === "'") {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (quote === '"') {
      if (ch === '$' || ch === '`' || ch === '\r' || ch === '\n') {
        // Double-quoted shell variable/command substitution: never generated by static installers.
        return []
      }
      if (ch === '"') {
        quote = null
      } else if (ch === '\\' && i + 1 < command.length) {
        const next = command[i + 1]!
        if (next === '$' || next === '`') {
          return []
        }
        if (next === '"' || next === '\\') {
          current += next
          i++
        } else {
          current += ch
        }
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
    if (/[`$;|&<>()\r\n]/.test(ch)) {
      // Compound shell command / substitution / redirection: refuse to match as a managed static command.
      return []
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
 * Lenient lexical word scanner for retained-command reference inspection.
 * Preserves literal characters inside quotes (including POSIX `'"'"'` apostrophe splicing)
 * while splitting on unquoted whitespace and shell operators (`&&`, `;`, `|`, etc.).
 */
function extractShellWordsLenient(command: string): string[] {
  const words: string[] = []
  let current = ''
  let inWord = false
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
      inWord = true
      continue
    }
    if (/\s|[;|&<>()`]/.test(ch)) {
      if (inWord) {
        words.push(current)
        current = ''
        inWord = false
      }
      continue
    }
    if (ch === '\\' && i + 1 < command.length && !WINDOWS_ABS_RE.test(current)) {
      const next = command[i + 1]!
      if (next === "'" || next === '"' || next === ' ') {
        current += next
        inWord = true
        i++
        continue
      }
    }
    current += ch
    inWord = true
  }

  if (inWord) {
    words.push(current)
  }
  return words
}

function collectManagedLegacyRoots(legacyDir: string): string[] {
  const normalizedBase = WINDOWS_ABS_RE.test(legacyDir)
    ? stripTrailingSeparators(normalizeSlashes(legacyDir)).replace(/\/+/g, '/')
    : stripTrailingSeparators(normalizeSlashes(resolve(legacyDir))).replace(/\/+/g, '/')
  const roots = new Set<string>([normalizedBase])
  try {
    const inspection = inspectPathNoFollow(legacyDir)
    if (inspection.state === 'exists' && inspection.stat.isDirectory() && !inspection.stat.isSymbolicLink()) {
      roots.add(stripTrailingSeparators(normalizeSlashes(realpathSync(stripTrailingSeparators(legacyDir)))).replace(/\/+/g, '/'))
    }
  } catch {
    // Ignore if legacyDir cannot be resolved on disk.
  }
  return Array.from(roots)
}

function matchManagedBridgeScriptPath(
  rawScript: string,
  legacyDir?: string,
): { matched: true; instanceId?: string } | { matched: false } {
  if (!isAbsoluteScriptPath(rawScript)) return { matched: false }
  const normalizedScript = normalizeSlashes(rawScript).replace(/\/+/g, '/')
  if (normalizedScript.split('/').includes('..')) return { matched: false }

  if (legacyDir !== undefined) {
    const caseInsensitive = isCaseInsensitivePath(rawScript) || isCaseInsensitivePath(legacyDir)
    const scriptComparable = caseInsensitive ? normalizedScript.toLowerCase() : normalizedScript
    for (const root of collectManagedLegacyRoots(legacyDir)) {
      const rootComparable = caseInsensitive ? root.toLowerCase() : root
      if (!scriptComparable.startsWith(`${rootComparable}/`)) continue
      const remainder = scriptComparable.slice(rootComparable.length + 1)
      const parts = remainder.split('/')
      if (parts.length === 1 && parts[0] === 'bridge.py') {
        return { matched: true }
      }
      if (parts.length === 2 && UUID_DIR_RE.test(parts[0]!) && parts[1] === 'bridge.py') {
        return { matched: true, instanceId: parts[0]!.toLowerCase() }
      }
    }
    return { matched: false }
  }

  const fallback = LEGACY_BRIDGE_PATH_RE.exec(normalizedScript)
  if (!fallback) return { matched: false }
  return fallback[1] ? { matched: true, instanceId: fallback[1].toLowerCase() } : { matched: true }
}

function classifyLegacyTeamCodexHookCommand(command: string, legacyDir?: string): LegacyHookMatch | null {
  if (!command || typeof command !== 'string') return null
  const lower = command.toLowerCase()
  if (lower.includes('arkme-agent-sync') || lower.includes('collector.py')) return null

  const tokens = splitHookCommandTokens(command)
  if (tokens.length !== 3 && tokens.length !== 6) return null

  const interpreter = tokens[0]!
  const rawScript = tokens[1]!
  const subcommand = tokens[2]!

  if (!isPythonExecutableToken(interpreter)) return null
  const scriptMatch = matchManagedBridgeScriptPath(rawScript, legacyDir)
  if (!scriptMatch.matched) return null

  if (tokens.length === 3) {
    if (subcommand !== 'record') return null
    return scriptMatch.instanceId
      ? { kind: 'v1_instance', instanceId: scriptMatch.instanceId }
      : { kind: 'v1_root' }
  }

  // v2 exact 6-token grammar: <python> <bridge.py> capture <uuid> --home-key <64-hex>
  if (
    subcommand === 'capture'
    && UUID_DIR_RE.test(tokens[3]!)
    && tokens[4] === '--home-key'
    && SHA256_HEX_RE.test(tokens[5]!)
  ) {
    return {
      kind: 'v2',
      instanceId: tokens[3]!.toLowerCase(),
      homeKey: tokens[5]!.toLowerCase(),
    }
  }
  return null
}

/**
 * Strictly identify legacy `team-codex` hook commands matching the exact v1/v2 installer grammar:
 * - v1: `<python> <managed-bridge.py> record` (exactly 3 tokens)
 * - v2: `<python> <managed-bridge.py> capture <uuid> --home-key <64-hex-sha256>` (exactly 6 tokens)
 * When `legacyDir` is provided, matches ONLY scripts inside that managed directory (resolved or realpath).
 * Explicitly excludes new AI Warroom collector (`arkme-agent-sync/collector.py`), compound/expanded shell commands,
 * non-Python executables, arbitrary nested paths, external same-named scripts, and user custom hooks.
 */
export function isLegacyTeamCodexHookCommand(command: string, legacyDir?: string): boolean {
  return classifyLegacyTeamCodexHookCommand(command, legacyDir) !== null
}

function textReferencesManagedBridgeRoot(text: string, roots: readonly string[], legacyDir: string): boolean {
  const normalized = normalizeSlashes(text).replace(/\/+/g, '/')
  const caseInsensitive = isCaseInsensitivePath(normalized) || isCaseInsensitivePath(legacyDir)
  const haystack = caseInsensitive ? normalized.toLowerCase() : normalized
  for (const root of roots) {
    const targetRoot = caseInsensitive ? root.toLowerCase() : root
    const escapedRoot = targetRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const rootBridgeRe = new RegExp(
      `(?:^|[\\s'"\`(=;:|&])${escapedRoot}(?:/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?/bridge\\.py(?:$|[\\s'"\`\\);|&<>])`,
      caseInsensitive ? 'i' : '',
    )
    if (rootBridgeRe.test(haystack)) return true
  }
  return false
}

/**
 * Check whether a retained (non-removed) hook command still references a managed `bridge.py` script
 * inside `legacyDir` that `removeManagedScripts` would otherwise delete (e.g. compound shell commands,
 * `VAR=...` / `--flag=...` assignments, `bash -c` wrappers, or non-target subcommands such as `enroll`,
 * including apostrophe-containing paths). External unrelated `bridge.py` paths return false.
 */
function retainedCommandReferencesManagedBridge(command: string, legacyDir: string): boolean {
  if (!command.toLowerCase().includes('bridge.py')) return false

  const roots = collectManagedLegacyRoots(legacyDir)

  const checkWord = (word: string): boolean => {
    if (matchManagedBridgeScriptPath(word, legacyDir).matched) return true
    const eqIdx = word.indexOf('=')
    if (eqIdx > 0 && eqIdx + 1 < word.length) {
      const rhs = word.slice(eqIdx + 1)
      if (matchManagedBridgeScriptPath(rhs, legacyDir).matched) return true
    }
    return false
  }

  // 1. Check leniently tokenized words (preserves literal apostrophes from POSIX `'"'"'` quoting).
  for (const word of extractShellWordsLenient(command)) {
    if (checkWord(word)) return true
    if (word.toLowerCase().includes('bridge.py') && textReferencesManagedBridgeRoot(word, roots, legacyDir)) {
      return true
    }
    if (word.toLowerCase().includes('bridge.py')) {
      for (const nested of extractShellWordsLenient(word)) {
        if (checkWord(nested)) return true
      }
    }
  }

  // 2. Fallback check on raw command and POSIX apostrophe-spliced text (without stripping literal apostrophes).
  if (textReferencesManagedBridgeRoot(command, roots, legacyDir)) return true
  const spliced = command.replace(/'"'"'/g, "'")
  if (spliced !== command && textReferencesManagedBridgeRoot(spliced, roots, legacyDir)) return true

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
    safeUnlink(tmpPath)
    throw error
  }
}

function readPersistedState(statePath: string): PersistedCleanupState | undefined {
  try {
    const inspection = inspectPathNoFollow(statePath)
    if (inspection.state !== 'exists') return undefined
    if (!inspection.stat.isFile() || inspection.stat.isSymbolicLink() || inspection.stat.size > 65_536) return undefined
    const parsed: unknown = JSON.parse(readFileSync(statePath, 'utf8'))
    if (!isPlainObject(parsed)) return undefined
    if (parsed.version !== MIGRATION_VERSION) return undefined
    if (parsed.status !== 'done' && parsed.status !== 'retry') return undefined
    const pendingV1Claims = parsed.status === 'retry' && Array.isArray(parsed.pendingV1Claims)
      ? parsed.pendingV1Claims
        .filter((item): item is PersistedV1ClaimApproval =>
          isPlainObject(item)
          && typeof item.homeKey === 'string' && SHA256_HEX_RE.test(item.homeKey)
          && typeof item.instanceId === 'string' && UUID_DIR_RE.test(item.instanceId)
          && typeof item.claimSha256 === 'string' && SHA256_HEX_RE.test(item.claimSha256))
        .map(item => ({
          homeKey: item.homeKey.toLowerCase(),
          instanceId: item.instanceId.toLowerCase(),
          claimSha256: item.claimSha256.toLowerCase(),
        }))
      : undefined
    return {
      version: 1,
      status: parsed.status,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
      hooksRemoved: typeof parsed.hooksRemoved === 'number' ? parsed.hooksRemoved : 0,
      scriptsRemoved: typeof parsed.scriptsRemoved === 'number' ? parsed.scriptsRemoved : 0,
      ...(pendingV1Claims && pendingV1Claims.length > 0 ? { pendingV1Claims } : {}),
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
    const inspection = inspectPathNoFollow(statePath)
    if (inspection.state === 'exists' && inspection.stat.isSymbolicLink()) return
    writeAtomicJson(statePath, state)
  } catch {
    // Cleanup state persistence failure must never crash desktop startup.
  }
}

function resolveCodexDir(options: LegacyTeamCodexCleanupOptions): string {
  const baseHome = stripTrailingSeparators(options.homeDir ?? homedir())
  if (options.codexHome !== undefined && options.codexHome.trim() !== '') {
    return stripTrailingSeparators(expandHomePrefix(options.codexHome.trim(), baseHome))
  }
  const envHome = process.env.CODEX_HOME?.trim()
  if (envHome) {
    return stripTrailingSeparators(expandHomePrefix(envHome, baseHome))
  }
  return stripTrailingSeparators(join(baseHome, '.codex'))
}

function computeCodexHomeKey(codexDir: string, codexDirExists: boolean): string {
  const canonical = codexDirExists ? realpathSync(codexDir) : resolve(codexDir)
  return createHash('sha256').update(canonical).digest('hex')
}

function isLegacyV1Claim(parsed: Record<string, unknown>): boolean {
  if (parsed.homeKey !== undefined) return false
  if (parsed.version !== undefined && parsed.version !== 1) return false
  return typeof parsed.sessionId === 'string' && V1_SESSION_ID_RE.test(parsed.sessionId)
}

/**
 * Capture instance-and-claim-bound retry approvals immediately after v1 hooks are committed out of `hooks.json`.
 * Approvals are bound to `(homeKey, instanceId, claimSha256)` so a retry can finish cleaning these exact claims
 * even after the hooks are already gone, without ever authorizing new or modified v1 claims created later.
 */
function captureNewV1ClaimApprovals(
  legacyDir: string,
  currentHomeKey: string,
  removedV1RootHook: boolean,
  removedV1InstanceIds: ReadonlySet<string>,
): PersistedV1ClaimApproval[] {
  if (!removedV1RootHook && removedV1InstanceIds.size === 0) return []
  const legacyInspection = inspectPathNoFollow(legacyDir)
  if (legacyInspection.state !== 'exists' || !legacyInspection.stat.isDirectory() || legacyInspection.stat.isSymbolicLink()) {
    return []
  }

  let entries: Dirent<string>[]
  try {
    entries = readdirSync(legacyDir, { withFileTypes: true, encoding: 'utf8' })
  } catch {
    return []
  }

  const approvals: PersistedV1ClaimApproval[] = []
  const normalizedHomeKey = currentHomeKey.toLowerCase()
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !UUID_DIR_RE.test(entry.name)) continue
    const normalizedId = entry.name.toLowerCase()
    if (!removedV1RootHook && !removedV1InstanceIds.has(normalizedId)) continue
    const claimPath = join(legacyDir, entry.name, 'claim.json')
    const claimInspection = inspectPathNoFollow(claimPath)
    if (
      claimInspection.state !== 'exists'
      || claimInspection.stat.isSymbolicLink()
      || !claimInspection.stat.isFile()
      || claimInspection.stat.size > MAX_CLAIM_FILE_BYTES
    ) {
      continue
    }
    try {
      const claimBytes = readFileSync(claimPath)
      const parsed: unknown = JSON.parse(claimBytes.toString('utf8'))
      if (isPlainObject(parsed) && isLegacyV1Claim(parsed)) {
        approvals.push({
          homeKey: normalizedHomeKey,
          instanceId: normalizedId,
          claimSha256: sha256Buffer(claimBytes),
        })
      }
    } catch {
      // Unreadable claims are handled conservatively by auditInstanceBindings.
    }
  }
  return approvals
}

function mergeV1ClaimApprovals(
  existing: readonly PersistedV1ClaimApproval[],
  added: readonly PersistedV1ClaimApproval[],
): PersistedV1ClaimApproval[] {
  const byKey = new Map<string, PersistedV1ClaimApproval>()
  for (const item of [...existing, ...added]) {
    byKey.set(`${item.homeKey}:${item.instanceId}:${item.claimSha256}`, item)
  }
  return Array.from(byKey.values())
}

function pruneStillPresentV1Approvals(
  legacyDir: string,
  approvals: readonly PersistedV1ClaimApproval[],
): PersistedV1ClaimApproval[] {
  if (approvals.length === 0) return []
  const legacyInspection = inspectPathNoFollow(legacyDir)
  if (legacyInspection.state === 'missing') {
    return []
  }
  // Keep approvals intact when legacyDir cannot be verified due to transient access errors.
  if (legacyInspection.state === 'error' || !legacyInspection.stat.isDirectory() || legacyInspection.stat.isSymbolicLink()) {
    return Array.from(approvals)
  }

  const kept: PersistedV1ClaimApproval[] = []
  for (const item of approvals) {
    const claimPath = join(legacyDir, item.instanceId, 'claim.json')
    const claimInspection = inspectPathNoFollow(claimPath)
    if (claimInspection.state === 'missing') {
      // Confirmed deleted: revoke approval.
      continue
    }
    if (
      claimInspection.state === 'error'
      || claimInspection.stat.isSymbolicLink()
      || !claimInspection.stat.isFile()
      || claimInspection.stat.size > MAX_CLAIM_FILE_BYTES
    ) {
      // Transient error or unverifiable state: preserve approval for retry (final delete still verifies hash).
      kept.push(item)
      continue
    }
    try {
      const actualHash = sha256Buffer(readFileSync(claimPath))
      if (actualHash === item.claimSha256) {
        kept.push(item)
      }
      // Confirmed digest mismatch: revoke stale approval.
    } catch {
      // Transient read error (e.g. EACCES/EIO): preserve approval until claim can be verified.
      kept.push(item)
    }
  }
  return kept
}

function auditInstanceBindings(
  legacyDir: string,
  currentHomeKey: string,
  approvedV1Claims: readonly PersistedV1ClaimApproval[],
): InstanceBindingAudit {
  const coveredInstanceIds = new Set<string>()
  const uncoveredInstanceIds = new Set<string>()
  const instanceClaimSnapshots = new Map<string, Buffer | null>()
  let hasUnreadableClaim = false

  const legacyInspection = inspectPathNoFollow(legacyDir)
  if (legacyInspection.state !== 'exists' || !legacyInspection.stat.isDirectory() || legacyInspection.stat.isSymbolicLink()) {
    return { coveredInstanceIds, uncoveredInstanceIds, hasUnreadableClaim, instanceClaimSnapshots }
  }

  let entries: Dirent<string>[] = []
  try {
    entries = readdirSync(legacyDir, { withFileTypes: true, encoding: 'utf8' })
  } catch {
    return { coveredInstanceIds, uncoveredInstanceIds, hasUnreadableClaim: true, instanceClaimSnapshots }
  }

  const normalizedHomeKey = currentHomeKey.toLowerCase()
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !UUID_DIR_RE.test(entry.name)) continue
    const normalizedId = entry.name.toLowerCase()
    const claimPath = join(legacyDir, entry.name, 'claim.json')
    const claimInspection = inspectPathNoFollow(claimPath)
    if (claimInspection.state === 'missing') {
      instanceClaimSnapshots.set(entry.name, null)
      coveredInstanceIds.add(entry.name)
      continue
    }
    if (
      claimInspection.state === 'error'
      || claimInspection.stat.isSymbolicLink()
      || !claimInspection.stat.isFile()
      || claimInspection.stat.size > MAX_CLAIM_FILE_BYTES
    ) {
      hasUnreadableClaim = true
      uncoveredInstanceIds.add(entry.name)
      continue
    }
    try {
      const claimBytes = readFileSync(claimPath)
      instanceClaimSnapshots.set(entry.name, claimBytes)
      const parsed: unknown = JSON.parse(claimBytes.toString('utf8'))
      if (!isPlainObject(parsed)) {
        hasUnreadableClaim = true
        uncoveredInstanceIds.add(entry.name)
        continue
      }
      if (typeof parsed.homeKey === 'string' && SHA256_HEX_RE.test(parsed.homeKey.trim())) {
        if (parsed.homeKey.trim().toLowerCase() === normalizedHomeKey) {
          coveredInstanceIds.add(entry.name)
        } else {
          uncoveredInstanceIds.add(entry.name)
        }
      } else if (isLegacyV1Claim(parsed)) {
        // Real v1 `connect()` wrote `{ sessionId, title, at }` with no `version` or `homeKey`.
        // Unify first-run and retry checks strictly on exact `(homeKey, instanceId, claimSha256)` approval.
        const claimSha256 = sha256Buffer(claimBytes)
        const hasApproval = approvedV1Claims.some(
          item => item.homeKey === normalizedHomeKey && item.instanceId === normalizedId && item.claimSha256 === claimSha256,
        )
        if (hasApproval) {
          coveredInstanceIds.add(entry.name)
        } else {
          uncoveredInstanceIds.add(entry.name)
        }
      } else {
        hasUnreadableClaim = true
        uncoveredInstanceIds.add(entry.name)
      }
    } catch {
      hasUnreadableClaim = true
      uncoveredInstanceIds.add(entry.name)
    }
  }

  return { coveredInstanceIds, uncoveredInstanceIds, hasUnreadableClaim, instanceClaimSnapshots }
}

function verifySingleInstanceSnapshot(
  legacyDir: string,
  instanceId: string,
  expectedClaimBytes: Buffer | null,
): boolean {
  const subDir = join(legacyDir, instanceId)
  const subInspection = inspectPathNoFollow(subDir)
  if (subInspection.state === 'missing') {
    return expectedClaimBytes === null
  }
  if (subInspection.state !== 'exists' || subInspection.stat.isSymbolicLink() || !subInspection.stat.isDirectory()) {
    return false
  }
  const claimPath = join(subDir, 'claim.json')
  const claimInspection = inspectPathNoFollow(claimPath)
  if (expectedClaimBytes === null) {
    return claimInspection.state === 'missing'
  }
  if (claimInspection.state !== 'exists' || claimInspection.stat.isSymbolicLink() || !claimInspection.stat.isFile()) {
    return false
  }
  try {
    return readFileSync(claimPath).equals(expectedClaimBytes)
  } catch {
    return false
  }
}

function verifyInstanceBindingsUnchanged(legacyDir: string, audit: InstanceBindingAudit): boolean {
  const legacyInspection = inspectPathNoFollow(legacyDir)
  if (legacyInspection.state === 'missing') {
    return audit.instanceClaimSnapshots.size === 0
  }
  if (legacyInspection.state !== 'exists' || !legacyInspection.stat.isDirectory() || legacyInspection.stat.isSymbolicLink()) {
    return false
  }

  let entries: Dirent<string>[]
  try {
    entries = readdirSync(legacyDir, { withFileTypes: true, encoding: 'utf8' })
  } catch {
    return false
  }

  const currentUuidNames = new Set<string>()
  for (const entry of entries) {
    if (!UUID_DIR_RE.test(entry.name)) continue
    if (entry.isSymbolicLink() || !entry.isDirectory()) return false
    currentUuidNames.add(entry.name)
  }

  if (currentUuidNames.size !== audit.instanceClaimSnapshots.size) {
    return false
  }

  for (const [name, expectedBytes] of audit.instanceClaimSnapshots.entries()) {
    if (!currentUuidNames.has(name)) return false
    if (!verifySingleInstanceSnapshot(legacyDir, name, expectedBytes)) return false
  }

  return true
}

function hasPendingManagedScripts(legacyDir: string): boolean {
  try {
    const legacyInspection = inspectPathNoFollow(legacyDir)
    if (legacyInspection.state !== 'exists' || !legacyInspection.stat.isDirectory() || legacyInspection.stat.isSymbolicLink()) {
      return false
    }
    for (const name of TOP_LEVEL_MANAGED_FILES) {
      const st = inspectPathNoFollow(join(legacyDir, name))
      if (st.state === 'exists' && !st.stat.isSymbolicLink()) return true
    }
    for (const entry of readdirSync(legacyDir, { withFileTypes: true, encoding: 'utf8' })) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || !UUID_DIR_RE.test(entry.name)) continue
      const subDir = join(legacyDir, entry.name)
      for (const name of INSTANCE_MANAGED_FILES) {
        const st = inspectPathNoFollow(join(subDir, name))
        if (st.state === 'exists' && !st.stat.isSymbolicLink()) return true
      }
      const inbox = inspectPathNoFollow(join(subDir, 'inbox'))
      if (inbox.state === 'exists' && !inbox.stat.isSymbolicLink()) return true
    }
  } catch {
    return true
  }
  return false
}

function removeManagedScripts(
  legacyDir: string,
  options: {
    removeTopLevelBridge: boolean
    allowedInstanceIds: ReadonlySet<string>
    instanceClaimSnapshots: ReadonlyMap<string, Buffer | null>
    onBeforeInstanceRemove?: (instanceId: string) => void
  },
): { removed: number; failed: boolean; concurrentBindingChange: boolean } {
  let removed = 0
  let failed = false
  let concurrentBindingChange = false
  const legacyInspection = inspectPathNoFollow(legacyDir)
  if (legacyInspection.state === 'missing') return { removed, failed, concurrentBindingChange }
  if (legacyInspection.state === 'error') return { removed, failed: true, concurrentBindingChange }
  if (!legacyInspection.stat.isDirectory() || legacyInspection.stat.isSymbolicLink()) {
    return { removed, failed, concurrentBindingChange }
  }

  // 1. Clean ONLY audited, covered UUID instance directories, re-verifying each instance's claim snapshot right before touching it.
  for (const instanceId of options.allowedInstanceIds) {
    options.onBeforeInstanceRemove?.(instanceId)
    const expectedClaimBytes = options.instanceClaimSnapshots.get(instanceId) ?? null
    if (!verifySingleInstanceSnapshot(legacyDir, instanceId, expectedClaimBytes)) {
      concurrentBindingChange = true
      failed = true
      continue
    }

    const subDir = join(legacyDir, instanceId)
    const subInspection = inspectPathNoFollow(subDir)
    if (subInspection.state === 'missing') continue
    if (subInspection.state === 'error') {
      failed = true
      continue
    }
    if (!subInspection.stat.isDirectory() || subInspection.stat.isSymbolicLink()) continue

    for (const name of INSTANCE_MANAGED_FILES) {
      const filePath = join(subDir, name)
      const inspection = inspectPathNoFollow(filePath)
      if (inspection.state === 'missing') continue
      if (inspection.state === 'error') {
        failed = true
        continue
      }
      try {
        if (inspection.stat.isFile() && !inspection.stat.isSymbolicLink()) {
          unlinkSync(filePath)
          removed++
        }
      } catch {
        failed = true
      }
    }
    const inboxDir = join(subDir, 'inbox')
    const inboxInspection = inspectPathNoFollow(inboxDir)
    if (inboxInspection.state === 'error') {
      failed = true
    } else if (inboxInspection.state === 'exists' && inboxInspection.stat.isDirectory() && !inboxInspection.stat.isSymbolicLink()) {
      try {
        rmSync(inboxDir, { recursive: true, force: false })
        removed++
      } catch {
        failed = true
      }
    }
    try {
      if (existsSync(subDir) && readdirSync(subDir).length === 0) {
        rmdirSync(subDir)
      }
    } catch {
      // Preserve non-empty or busy directories without failing cleanup.
    }
  }

  // 2. Before unlinking shared bridge.py, verify NO remaining/rebound/new UUID instance still holds managed artifacts or claims.
  let canRemoveBridge = options.removeTopLevelBridge && !failed && !concurrentBindingChange
  if (canRemoveBridge) {
    try {
      for (const entry of readdirSync(legacyDir, { withFileTypes: true, encoding: 'utf8' })) {
        if (!UUID_DIR_RE.test(entry.name)) continue
        if (!options.allowedInstanceIds.has(entry.name)) {
          canRemoveBridge = false
          concurrentBindingChange = true
          failed = true
          break
        }
        const subDir = join(legacyDir, entry.name)
        const claimSt = inspectPathNoFollow(join(subDir, 'claim.json'))
        const controlSt = inspectPathNoFollow(join(subDir, 'control.json'))
        const bridgeSt = inspectPathNoFollow(join(subDir, 'bridge.py'))
        if (claimSt.state !== 'missing' || controlSt.state !== 'missing' || bridgeSt.state !== 'missing') {
          canRemoveBridge = false
          concurrentBindingChange = true
          failed = true
          break
        }
      }
    } catch {
      canRemoveBridge = false
      failed = true
    }
  }

  for (const name of TOP_LEVEL_MANAGED_FILES) {
    if (name === 'bridge.py' && !canRemoveBridge) continue
    const filePath = join(legacyDir, name)
    const inspection = inspectPathNoFollow(filePath)
    if (inspection.state === 'missing') continue
    if (inspection.state === 'error') {
      failed = true
      continue
    }
    try {
      if (inspection.stat.isFile() && !inspection.stat.isSymbolicLink()) {
        unlinkSync(filePath)
        removed++
      }
    } catch {
      failed = true
    }
  }

  return { removed, failed, concurrentBindingChange }
}

function verifyHooksSnapshotMatches(
  codexDir: string,
  hooksPath: string,
  expectedBytes: Buffer | undefined,
): boolean {
  const codexInspection = inspectPathNoFollow(codexDir)
  if (expectedBytes === undefined) {
    if (codexInspection.state === 'missing') return true
    if (codexInspection.state !== 'exists' || codexInspection.stat.isSymbolicLink() || !codexInspection.stat.isDirectory()) {
      return false
    }
    return inspectPathNoFollow(hooksPath).state === 'missing'
  }

  if (codexInspection.state !== 'exists' || codexInspection.stat.isSymbolicLink() || !codexInspection.stat.isDirectory()) {
    return false
  }
  const hooksInspection = inspectPathNoFollow(hooksPath)
  if (hooksInspection.state !== 'exists' || hooksInspection.stat.isSymbolicLink() || !hooksInspection.stat.isFile()) {
    return false
  }
  try {
    return readFileSync(hooksPath).equals(expectedBytes)
  } catch {
    return false
  }
}

/**
 * Versioned, idempotent, retryable startup migration that removes legacy `team-codex` hooks
 * from `~/.codex/hooks.json` BEFORE cleaning managed scripts, while strictly preserving:
 * - New AI Warroom collector (`arkme-agent-sync/collector.py`) and user custom/compound/external hooks
 * - External AI MCP config (`~/.codex/config.toml`)
 * - Historical `team-codex/journal.sqlite` (+ WAL/SHM) on disk (stopped, never opened or deleted)
 * - Symlinked/inaccessible/corrupted/oversized `hooks.json` or `codexDir` (including trailing-slash symlinks)
 * - Uncovered `CODEX_HOME` bindings recorded in v2 `claim.json.homeKey` or unverified v1 `claim.json`
 */
export function shouldRunLegacyTeamCodexCleanupOnStartup(
  env: NodeJS.ProcessEnv = process.env,
  explicitEnabled?: boolean,
): boolean {
  if (explicitEnabled !== undefined) return explicitEnabled
  return !env.VITEST
}

export function runLegacyTeamCodexCleanup(options: LegacyTeamCodexCleanupOptions): LegacyTeamCodexCleanupReport {
  const now = options.now ?? Date.now
  const legacyDir = stripTrailingSeparators(join(options.stateDirectory, 'team-codex'))
  const statePath = join(options.stateDirectory, MIGRATION_STATE_FILENAME)
  const codexDir = resolveCodexDir(options)
  const hooksPath = join(codexDir, 'hooks.json')

  const previous = readPersistedState(statePath)
  let pendingV1Claims: PersistedV1ClaimApproval[] = previous?.status === 'retry'
    ? [...(previous.pendingV1Claims ?? [])]
    : []
  const legacyDirInspection = inspectPathNoFollow(legacyDir)
  const legacyDirExists = legacyDirInspection.state === 'exists'

  const makeRetry = (
    reason: string,
    hadLegacyState: boolean,
    hooksRemoved = 0,
    hooksBackupPath?: string,
    scriptsRemoved = 0,
  ): LegacyTeamCodexCleanupReport => {
    const remainingApprovals = pruneStillPresentV1Approvals(legacyDir, pendingV1Claims)
    persistState(options.stateDirectory, {
      version: MIGRATION_VERSION,
      status: 'retry',
      updatedAt: now(),
      hooksRemoved,
      scriptsRemoved,
      ...(remainingApprovals.length > 0 ? { pendingV1Claims: remainingApprovals } : {}),
      reason,
    })
    return {
      status: 'retry',
      hooksRemoved,
      ...(hooksBackupPath ? { hooksBackupPath } : {}),
      scriptsRemoved,
      hadLegacyState,
      reason,
    }
  }

  if (legacyDirInspection.state === 'error') {
    return makeRetry('legacy-dir-access-error', true)
  }
  if (legacyDirInspection.state === 'exists' && legacyDirInspection.stat.isSymbolicLink()) {
    return makeRetry('legacy-dir-symlink-preserved', true)
  }

  // Always inspect codexDir (trailing-slash-stripped) independently before hooksPath.
  const codexDirInspection = inspectPathNoFollow(codexDir)
  if (codexDirInspection.state === 'error') {
    return makeRetry('codex-dir-access-error', legacyDirExists || Boolean(previous))
  }
  if (codexDirInspection.state === 'exists') {
    if (codexDirInspection.stat.isSymbolicLink()) {
      return makeRetry('codex-dir-symlink-preserved', legacyDirExists || Boolean(previous))
    }
    if (!codexDirInspection.stat.isDirectory()) {
      return makeRetry('codex-dir-not-directory', legacyDirExists || Boolean(previous))
    }
  }

  const hooksInspection: PathInspection = codexDirInspection.state === 'exists'
    ? inspectPathNoFollow(hooksPath)
    : { state: 'missing' }
  if (hooksInspection.state === 'error') {
    return makeRetry('hooks-access-error', legacyDirExists || Boolean(previous))
  }
  const hooksExists = hooksInspection.state === 'exists'

  // Fast path: already completed and neither legacy managed scripts nor bridge.py hooks reappeared.
  if (previous?.status === 'done' && !hasPendingManagedScripts(legacyDir)) {
    let hooksNeedInspection = false
    if (hooksInspection.state === 'exists') {
      if (
        hooksInspection.stat.isSymbolicLink()
        || !hooksInspection.stat.isFile()
        || hooksInspection.stat.size > MAX_HOOKS_FILE_BYTES
      ) {
        hooksNeedInspection = true
      } else {
        try {
          hooksNeedInspection = readFileSync(hooksPath, 'utf8').includes('bridge.py')
        } catch {
          hooksNeedInspection = true
        }
      }
    }
    if (!hooksNeedInspection) {
      return {
        status: 'done',
        hooksRemoved: 0,
        scriptsRemoved: 0,
        hadLegacyState: legacyDirExists || previous.hooksRemoved > 0 || previous.scriptsRemoved > 0,
      }
    }
  }

  // Fresh install fast path: no legacy dir, no hooks.json, no previous state -> zero disk writes.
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
  let retainedHookReferencesBridge = false
  let expectedHooksBytesAfterStep1: Buffer | undefined
  let removedV1RootHook = false
  const removedV1InstanceIds = new Set<string>()

  // Step 1: Inspect and strip ONLY strictly-matched legacy team-codex entries from `hooks.json`.
  // Never delete managed scripts if hooks.json could not be verified/updated safely.
  if (hooksInspection.state === 'exists') {
    try {
      if (hooksInspection.stat.isSymbolicLink()) {
        return makeRetry('hooks-symlink-preserved', legacyDirExists || Boolean(previous))
      }
      if (!hooksInspection.stat.isFile()) {
        return makeRetry('hooks-not-regular-file', legacyDirExists || Boolean(previous))
      }
      if (hooksInspection.stat.size > MAX_HOOKS_FILE_BYTES) {
        return makeRetry('hooks-too-large-preserved', legacyDirExists || Boolean(previous))
      }

      const originalBytes = readFileSync(hooksPath)
      expectedHooksBytesAfterStep1 = originalBytes

      let parsed: unknown
      try {
        parsed = JSON.parse(originalBytes.toString('utf8'))
      } catch {
        return makeRetry('hooks-invalid-json-preserved', legacyDirExists || Boolean(previous))
      }

      if (!isPlainObject(parsed)) {
        return makeRetry('hooks-invalid-root-preserved', legacyDirExists || Boolean(previous))
      }

      if (parsed.hooks !== undefined) {
        if (!isPlainObject(parsed.hooks)) {
          return makeRetry('hooks-invalid-map-preserved', legacyDirExists || Boolean(previous))
        }

        const nextHooks: Record<string, unknown> = {}
        for (const [eventName, groups] of Object.entries(parsed.hooks)) {
          if (!Array.isArray(groups)) {
            if (retainedCommandReferencesManagedBridge(JSON.stringify(groups), legacyDir)) {
              retainedHookReferencesBridge = true
            }
            nextHooks[eventName] = groups
            continue
          }
          const nextGroups: unknown[] = []
          for (const group of groups) {
            if (!isPlainObject(group) || !Array.isArray(group.hooks)) {
              if (retainedCommandReferencesManagedBridge(JSON.stringify(group), legacyDir)) {
                retainedHookReferencesBridge = true
              }
              nextGroups.push(group)
              continue
            }
            const originalCount = group.hooks.length
            const kept = group.hooks.filter(item => {
              if (isPlainObject(item) && typeof item.command === 'string') {
                const match = classifyLegacyTeamCodexHookCommand(item.command, legacyDir)
                if (match !== null) {
                  hooksRemoved++
                  if (match.kind === 'v1_root') {
                    removedV1RootHook = true
                  } else if (match.kind === 'v1_instance') {
                    removedV1InstanceIds.add(match.instanceId)
                  }
                  return false
                }
                if (retainedCommandReferencesManagedBridge(item.command, legacyDir)) {
                  retainedHookReferencesBridge = true
                }
                return true
              }
              if (retainedCommandReferencesManagedBridge(JSON.stringify(item), legacyDir)) {
                retainedHookReferencesBridge = true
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
          const nextBytes = Buffer.from(`${JSON.stringify(nextConfig, null, 2)}\n`, 'utf8')
          const backupPath = join(codexDir, `hooks.json.arkme-cleanup-backup-${randomUUID().replace(/-/g, '')}`)
          const tmpPath = `${hooksPath}.${randomUUID()}.tmp`

          // Prepare backup and replacement temp file BEFORE the final CAS check to minimize race window.
          writeFileSync(backupPath, originalBytes, { mode: 0o600, flag: 'wx' })
          try {
            writeFileSync(tmpPath, nextBytes, { mode: 0o600, flag: 'wx' })
          } catch (error) {
            safeUnlink(backupPath)
            throw error
          }

          options.onBeforeHooksCommit?.()

          if (!verifyHooksSnapshotMatches(codexDir, hooksPath, originalBytes)) {
            safeUnlink(tmpPath)
            safeUnlink(backupPath)
            return makeRetry('hooks-concurrent-modification', true)
          }

          try {
            renameSync(tmpPath, hooksPath)
          } catch (error) {
            safeUnlink(tmpPath)
            throw error
          }
          hooksBackupPath = backupPath
          expectedHooksBytesAfterStep1 = nextBytes
        }
      }
    } catch {
      return makeRetry('hooks-cleanup-io-error', legacyDirExists || Boolean(previous))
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

  // Compute current Codex homeKey and snapshot exact claim-bound approvals ONLY AFTER hooks.json commit succeeded.
  let currentHomeKey: string
  try {
    currentHomeKey = computeCodexHomeKey(codexDir, codexDirInspection.state === 'exists')
  } catch {
    return makeRetry('codex-dir-access-error', true, hooksRemoved, hooksBackupPath, 0)
  }
  if (removedV1RootHook || removedV1InstanceIds.size > 0) {
    const newlyApproved = captureNewV1ClaimApprovals(legacyDir, currentHomeKey, removedV1RootHook, removedV1InstanceIds)
    pendingV1Claims = mergeV1ClaimApprovals(pendingV1Claims, newlyApproved)
  }
  options.onAfterV1ApprovalCapture?.()

  // If any retained hook still references our managed bridge.py, preserve managed scripts and request retry.
  if (retainedHookReferencesBridge) {
    return makeRetry('retained-hook-references-bridge', true, hooksRemoved, hooksBackupPath, 0)
  }

  // Step 2: Snapshot & audit instance bindings (v2 `claim.json.homeKey` + exact claimSha256-bound v1 approvals).
  const bindingAudit = auditInstanceBindings(legacyDir, currentHomeKey, pendingV1Claims)
  const hasUncoveredBindings = bindingAudit.uncoveredInstanceIds.size > 0 || bindingAudit.hasUnreadableClaim

  // Re-verify BOTH hooks.json AND instance bindings right before touching managed scripts.
  options.onBeforeScriptsRemove?.()
  if (!verifyHooksSnapshotMatches(codexDir, hooksPath, expectedHooksBytesAfterStep1)) {
    return makeRetry('hooks-concurrent-modification', true, hooksRemoved, hooksBackupPath, 0)
  }
  if (!verifyInstanceBindingsUnchanged(legacyDir, bindingAudit)) {
    return makeRetry('legacy-bindings-concurrent-modification', true, hooksRemoved, hooksBackupPath, 0)
  }

  // Step 3: Remove ONLY audited covered instances (re-verifying each claim snapshot right before deletion)
  // and top-level bridge.py when all bindings are covered and unchanged. Keep journal.sqlite untouched.
  const scriptResult = removeManagedScripts(legacyDir, {
    removeTopLevelBridge: !hasUncoveredBindings,
    allowedInstanceIds: bindingAudit.coveredInstanceIds,
    instanceClaimSnapshots: bindingAudit.instanceClaimSnapshots,
    ...(options.onBeforeInstanceRemove ? { onBeforeInstanceRemove: options.onBeforeInstanceRemove } : {}),
  })

  if (scriptResult.concurrentBindingChange) {
    return makeRetry('legacy-bindings-concurrent-modification', true, hooksRemoved, hooksBackupPath, scriptResult.removed)
  }

  if (hasUncoveredBindings) {
    return makeRetry('uncovered-codex-home-binding', true, hooksRemoved, hooksBackupPath, scriptResult.removed)
  }

  if (scriptResult.failed) {
    return makeRetry('managed-script-removal-partial', true, hooksRemoved, hooksBackupPath, scriptResult.removed)
  }

  // Completed cleanly: persist `done` WITHOUT retaining any ephemeral pendingV1Claims approvals (R3 F4).
  persistState(options.stateDirectory, {
    version: MIGRATION_VERSION,
    status: 'done',
    updatedAt: now(),
    hooksRemoved,
    scriptsRemoved: scriptResult.removed,
  })

  return {
    status: 'done',
    hooksRemoved,
    ...(hooksBackupPath ? { hooksBackupPath } : {}),
    scriptsRemoved: scriptResult.removed,
    hadLegacyState: legacyDirExists || hooksRemoved > 0,
  }
}
