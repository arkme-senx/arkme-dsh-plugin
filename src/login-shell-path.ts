// PARITY_SPEC: docs/feature-parity/desktop-dsh-login-path-and-miniapp-ux.md (跨端对齐必读：仅在运行 DSH 时按需补齐用户登录 Shell PATH，不触碰桌面冷启动)
import { execFile } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import path from 'node:path'

const PATH_MARKER_START = '__ARKME_LOGIN_PATH_START__'
const PATH_MARKER_END = '__ARKME_LOGIN_PATH_END__'
const DEFAULT_PROBE_TIMEOUT_MS = 1_500
const SYSTEM_PATHS = new Set(['/usr/bin', '/bin', '/usr/sbin', '/sbin'])
const PRESERVED_SHELL_CONFIG_VARS = [
  'HOME',
  'USER',
  'LOGNAME',
  'ZDOTDIR',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'NVM_DIR',
  'VOLTA_HOME',
  'FNM_DIR',
  'PNPM_HOME',
  'ASDF_DIR',
  'ASDF_DATA_DIR',
  'MISE_DATA_DIR',
  'BUN_INSTALL',
  'GOPATH',
  'CARGO_HOME',
  'RUSTUP_HOME',
] as const

export interface LoginShellPathLogger {
  info?(message: string, ...args: unknown[]): void
  warn?(message: string, ...args: unknown[]): void
}

export interface HydrateDshPathOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDir?: string
  shellPath?: string
  timeoutMs?: number
  existsSyncImpl?: (p: string) => boolean
  readdirSyncImpl?: (p: string) => string[]
  probeShellImpl?: (
    shell: string,
    currentPath: string,
    timeoutMs: number,
    baseEnv: NodeJS.ProcessEnv,
  ) => Promise<string | undefined>
  logger?: LoginShellPathLogger
}

function isBundledHarnessBin(entry: string, bundledBinHint?: string): boolean {
  const normalized = entry.replace(/\\/g, '/').replace(/\/+$/, '')
  if (normalized === '') return false
  if (bundledBinHint && normalized === bundledBinHint.replace(/\\/g, '/').replace(/\/+$/, '')) {
    return true
  }
  return normalized.endsWith('/harness/node_modules/.bin')
    || (normalized.includes('/Arkme Harness/') && normalized.endsWith('/node_modules/.bin'))
}

function splitPathEntries(raw: string | undefined, delimiter: string): string[] {
  if (!raw) return []
  return raw
    .split(delimiter)
    .map((part) => part.trim())
    .filter((part) => part !== '')
}

function parseMarkedPath(stdout: string): string | undefined {
  const startIdx = stdout.indexOf(PATH_MARKER_START)
  if (startIdx < 0) return undefined
  const afterStart = startIdx + PATH_MARKER_START.length
  const endIdx = stdout.indexOf(PATH_MARKER_END, afterStart)
  if (endIdx < 0) return undefined
  const extracted = stdout.slice(afterStart, endIdx).trim()
  return extracted === '' ? undefined : extracted
}

function compareSemverDirDesc(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0)
  const pb = b.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0)
    if (diff !== 0) return diff
  }
  return b.localeCompare(a)
}

export function discoverCommonToolchainDirs(
  homeDir: string,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = existsSync,
  readdir: (p: string) => string[] = (dir) => readdirSync(dir),
): string[] {
  if (platform === 'win32') return []
  const candidates: string[] = [
    path.join(homeDir, '.local', 'toolchains', 'node-current', 'bin'),
    path.join(homeDir, '.volta', 'bin'),
    path.join(homeDir, '.fnm', 'current', 'bin'),
    path.join(homeDir, '.local', 'share', 'fnm', 'aliases', 'default', 'bin'),
    path.join(homeDir, '.asdf', 'shims'),
    path.join(homeDir, '.local', 'share', 'mise', 'shims'),
    path.join(homeDir, '.bun', 'bin'),
    path.join(homeDir, '.local', 'bin'),
    path.join(homeDir, 'go', 'bin'),
    path.join(homeDir, '.cargo', 'bin'),
  ]
  if (platform === 'darwin') {
    candidates.push('/opt/homebrew/bin', '/opt/homebrew/sbin')
  }
  candidates.push('/usr/local/bin')

  // Also check nvm latest installed version when nvm is used via interactive rc only.
  const nvmDir = path.join(homeDir, '.nvm', 'versions', 'node')
  try {
    if (exists(nvmDir)) {
      const versions = readdir(nvmDir).filter((name) => /^v?\d+/.test(name)).sort(compareSemverDirDesc)
      if (versions[0]) {
        candidates.unshift(path.join(nvmDir, versions[0], 'bin'))
      }
    }
  } catch { /* ignore */ }

  return candidates.filter((dir) => {
    try { return exists(dir) } catch { return false }
  })
}

/**
 * Merges login-shell PATH, existing process PATH, and verified fallback toolchain dirs.
 * Ordering contract:
 * 1. User non-system login-shell & existing non-bundled dirs (so real node/npm/pnpm/brew win)
 * 2. Verified fallback toolchain dirs (when user defined PATH only in interactive rc)
 * 3. Standard OS system dirs (/usr/bin, /bin, /usr/sbin, /sbin)
 * 4. Bundled harness `node_modules/.bin` shims LAST (fallback for machines without Node/pnpm;
 *    never shadowing real user `node` when running `npm` / `npx`!).
 */
export function mergeLoginShellPath(input: {
  currentPath?: string
  loginShellPath?: string
  fallbackDirs?: readonly string[]
  bundledBinHint?: string
  delimiter?: string
}): string {
  const delimiter = input.delimiter ?? path.delimiter
  const currentEntries = splitPathEntries(input.currentPath, delimiter)
  const loginEntries = splitPathEntries(input.loginShellPath, delimiter)
  const fallbackEntries = (input.fallbackDirs ?? []).map((p) => p.trim()).filter((p) => p !== '')

  const userDirs: string[] = []
  const systemDirs: string[] = []
  const bundledDirs: string[] = []
  const seen = new Set<string>()

  const pushUnique = (target: string[], entry: string) => {
    if (seen.has(entry)) return
    seen.add(entry)
    target.push(entry)
  }

  for (const entry of [...loginEntries, ...currentEntries, ...fallbackEntries]) {
    if (isBundledHarnessBin(entry, input.bundledBinHint)) {
      pushUnique(bundledDirs, entry)
    } else if (SYSTEM_PATHS.has(entry)) {
      pushUnique(systemDirs, entry)
    } else {
      pushUnique(userDirs, entry)
    }
  }

  return [...userDirs, ...systemDirs, ...bundledDirs].join(delimiter)
}

function buildProbeEnv(shell: string, currentPath: string, baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const probeEnv: NodeJS.ProcessEnv = {
    SHELL: shell,
    TERM: 'dumb',
    PATH: currentPath || '/usr/bin:/bin:/usr/sbin:/sbin',
  }
  for (const key of PRESERVED_SHELL_CONFIG_VARS) {
    const val = baseEnv[key] ?? process.env[key]
    if (typeof val === 'string' && val !== '') {
      probeEnv[key] = val
    }
  }
  return probeEnv
}

function runShellPathCommand(
  shell: string,
  args: string[],
  probeEnv: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false
    let hardTimer: ReturnType<typeof setTimeout> | undefined
    const finish = (value: string | undefined) => {
      if (settled) return
      settled = true
      if (hardTimer !== undefined) clearTimeout(hardTimer)
      resolve(value)
    }
    const forceKill = () => {
      try {
        if (child.pid !== undefined) child.kill('SIGKILL')
      } catch { /* ignore */ }
    }
    // Interactive bash/zsh ignore SIGTERM by default, so always use SIGKILL + hard deadline timer.
    const child = execFile(
      shell,
      args,
      {
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 256 * 1024,
        env: probeEnv,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          finish(undefined)
          return
        }
        finish(parseMarkedPath(String(stdout ?? '')))
      },
    )
    child.stdin?.end()
    hardTimer = setTimeout(() => {
      forceKill()
      finish(undefined)
    }, Math.max(50, timeoutMs + 50))
    hardTimer.unref?.()
  })
}

function combineUniquePathSegments(parts: Array<string | undefined>): string | undefined {
  const seen = new Set<string>()
  const merged: string[] = []
  for (const part of parts) {
    for (const seg of splitPathEntries(part, ':')) {
      if (!seen.has(seg)) {
        seen.add(seg)
        merged.push(seg)
      }
    }
  }
  return merged.length > 0 ? merged.join(':') : undefined
}

export async function probeUserLoginShellPath(
  shell: string,
  currentPath: string,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  baseEnv: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  const safeShell = shell.trim()
  if (safeShell === '') return undefined

  const probeEnv = buildProbeEnv(safeShell, currentPath, baseEnv)
  const printCmd = `printf "${PATH_MARKER_START}%s${PATH_MARKER_END}" "$PATH"`
  const shellBase = path.basename(safeShell).toLowerCase()

  if (shellBase === 'bash') {
    const [interactiveRcPath, loginProfilePath] = await Promise.all([
      runShellPathCommand(safeShell, ['-i', '-c', printCmd], probeEnv, timeoutMs),
      runShellPathCommand(safeShell, ['-l', '-c', printCmd], probeEnv, timeoutMs),
    ])
    return combineUniquePathSegments([interactiveRcPath, loginProfilePath])
  }

  if (shellBase === 'zsh' || shellBase === 'fish') {
    const interactiveResult = await runShellPathCommand(
      safeShell,
      ['-i', '-l', '-c', printCmd],
      probeEnv,
      timeoutMs,
    )
    if (interactiveResult !== undefined) {
      return interactiveResult
    }
  }

  return await runShellPathCommand(
    safeShell,
    ['-l', '-c', printCmd],
    probeEnv,
    timeoutMs,
  )
}

let hydrationPromise: Promise<string | undefined> | undefined

/**
 * Asynchronously hydrates `process.env.PATH` inside the DSH runtime process ONLY (never called
 * in standalone-core or desktop cold start). Subsequent `dsh-subprocess-local` bash tool calls
 * read `process.env` dynamically via `childEnv()` and immediately gain access to user toolchains
 * (`npm`, `node`, `npx`, `brew`, `go`, `python3`, etc.).
 */
export async function hydrateDshProcessPath(options: HydrateDshPathOptions = {}): Promise<string | undefined> {
  const platform = options.platform ?? process.platform
  if (platform === 'win32') return undefined

  const env = options.env ?? process.env
  const currentPath = env.PATH ?? ''
  const resolvedHome = options.homeDir ?? env.HOME ?? homedir()
  const shell = options.shellPath
    ?? (env.SHELL?.trim() || (() => { try { return userInfo().shell } catch { return undefined } })() || (platform === 'darwin' ? '/bin/zsh' : '/bin/sh'))
  const probe = options.probeShellImpl ?? probeUserLoginShellPath
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS

  let loginShellPath: string | undefined
  try {
    loginShellPath = await probe(shell, currentPath, timeoutMs, env)
  } catch {
    loginShellPath = undefined
  }

  const fallbackDirs = discoverCommonToolchainDirs(
    resolvedHome,
    platform,
    options.existsSyncImpl ?? existsSync,
    options.readdirSyncImpl ?? ((dir) => readdirSync(dir)),
  )

  const merged = mergeLoginShellPath({
    currentPath,
    ...(loginShellPath === undefined ? {} : { loginShellPath }),
    fallbackDirs,
  })

  if (merged !== '' && merged !== currentPath) {
    env.PATH = merged
    options.logger?.info?.('Hydrated DSH process PATH from login shell (%s)', shell)
  }
  return merged || currentPath
}

/** Idempotent once-per-DSH-process non-blocking hydration trigger. */
export function ensureDshProcessPathHydrated(logger?: LoginShellPathLogger): Promise<string | undefined> {
  if (hydrationPromise === undefined) {
    hydrationPromise = hydrateDshProcessPath(logger === undefined ? {} : { logger }).catch(() => undefined)
  }
  return hydrationPromise
}
