import { execFile, execFileSync } from 'node:child_process'
import { chmod, chmodSync, statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const WINDOWS_ACL_TIMEOUT_MS = 10_000
const WINDOWS_ACL_OUTPUT_LIMIT_BYTES = 1024 * 1024
const WINDOWS_SYSTEM_SID = 'S-1-5-18'
const WINDOWS_ADMINISTRATORS_SID = 'S-1-5-32-544'
const MAX_WINDOWS_ACL_CACHE_ENTRIES = 1024
type WindowsAclFingerprint = { dev: bigint; ino: bigint; birthtimeNs: bigint }
const windowsAclCache = new Map<string, WindowsAclFingerprint>()
let cachedWindowsUserSid: string | undefined

function windowsAclCacheKey(path: string, directory: boolean): string {
  return `${directory ? 'd' : 'f'}:${win32.toNamespacedPath(win32.resolve(path)).toLowerCase()}`
}

function fingerprintFromStat(info: { dev: bigint; ino: bigint; birthtimeNs: bigint }): WindowsAclFingerprint | undefined {
  if (info.ino <= 0n || info.birthtimeNs <= 0n) return undefined
  return { dev: info.dev, ino: info.ino, birthtimeNs: info.birthtimeNs }
}

function matchesWindowsAclCache(key: string, fingerprint: WindowsAclFingerprint | undefined): boolean {
  if (!fingerprint) return false
  const cached = windowsAclCache.get(key)
  if (!cached) return false
  if (cached.dev !== fingerprint.dev || cached.ino !== fingerprint.ino || cached.birthtimeNs !== fingerprint.birthtimeNs) {
    windowsAclCache.delete(key)
    return false
  }
  windowsAclCache.delete(key)
  windowsAclCache.set(key, cached)
  return true
}

function rememberWindowsAcl(key: string, fingerprint: WindowsAclFingerprint | undefined): void {
  if (!fingerprint) return
  windowsAclCache.delete(key)
  windowsAclCache.set(key, fingerprint)
  while (windowsAclCache.size > MAX_WINDOWS_ACL_CACHE_ENTRIES) {
    const oldest = windowsAclCache.keys().next().value
    if (oldest === undefined) break
    windowsAclCache.delete(oldest)
  }
}

function readWindowsFingerprintSync(path: string): WindowsAclFingerprint | undefined {
  try {
    return fingerprintFromStat(statSync(path, { bigint: true }))
  } catch {
    return undefined
  }
}

async function readWindowsFingerprint(path: string): Promise<WindowsAclFingerprint | undefined> {
  try {
    return fingerprintFromStat(await stat(path, { bigint: true }))
  } catch {
    return undefined
  }
}

function windowsExecutable(name: string): string {
  return join(process.env.SystemRoot?.trim() || 'C:\\Windows', 'System32', name)
}

function windowsUserSid(): string {
  if (cachedWindowsUserSid !== undefined) return cachedWindowsUserSid
  const output = execFileSync(windowsExecutable('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: WINDOWS_ACL_TIMEOUT_MS,
    maxBuffer: WINDOWS_ACL_OUTPUT_LIMIT_BYTES,
  })
  const sid = output.match(/S-\d(?:-\d+)+/i)?.[0]
  if (sid === undefined) throw new Error('无法识别当前 Windows 用户 SID')
  cachedWindowsUserSid = sid
  return sid
}

function windowsAclArguments(path: string, directory: boolean): string[] {
  const inheritance = directory ? '(OI)(CI)' : ''
  return [
    win32.toNamespacedPath(path),
    '/inheritance:r',
    '/grant:r',
    `*${windowsUserSid()}:${inheritance}F`,
    `*${WINDOWS_SYSTEM_SID}:${inheritance}F`,
    `*${WINDOWS_ADMINISTRATORS_SID}:${inheritance}F`,
  ]
}

function secureWindowsPathSync(path: string, directory: boolean): void {
  const cacheKey = windowsAclCacheKey(path, directory)
  const fingerprint = readWindowsFingerprintSync(path)
  if (matchesWindowsAclCache(cacheKey, fingerprint)) return
  windowsAclCache.delete(cacheKey)
  execFileSync(windowsExecutable('icacls.exe'), windowsAclArguments(path, directory), {
    encoding: 'utf8',
    windowsHide: true,
    timeout: WINDOWS_ACL_TIMEOUT_MS,
    maxBuffer: WINDOWS_ACL_OUTPUT_LIMIT_BYTES,
  })
  rememberWindowsAcl(cacheKey, fingerprint)
}

async function secureWindowsPath(path: string, directory: boolean): Promise<void> {
  const cacheKey = windowsAclCacheKey(path, directory)
  const fingerprint = await readWindowsFingerprint(path)
  if (matchesWindowsAclCache(cacheKey, fingerprint)) return
  windowsAclCache.delete(cacheKey)
  await execFileAsync(windowsExecutable('icacls.exe'), windowsAclArguments(path, directory), {
    encoding: 'utf8',
    windowsHide: true,
    timeout: WINDOWS_ACL_TIMEOUT_MS,
    maxBuffer: WINDOWS_ACL_OUTPUT_LIMIT_BYTES,
  })
  rememberWindowsAcl(cacheKey, fingerprint)
}

export function securePrivateDirectorySync(path: string): void {
  if (process.platform === 'win32') {
    secureWindowsPathSync(path, true)
    return
  }
  chmodSync(path, 0o700)
}

export function securePrivateFileSync(path: string): void {
  if (process.platform === 'win32') {
    secureWindowsPathSync(path, false)
    return
  }
  chmodSync(path, 0o600)
}

export async function securePrivateDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') {
    await secureWindowsPath(path, true)
    return
  }
  await new Promise<void>((resolve, reject) => {
    chmod(path, 0o700, error => error === null ? resolve() : reject(error))
  })
}

export async function securePrivateFile(path: string): Promise<void> {
  if (process.platform === 'win32') {
    await secureWindowsPath(path, false)
    return
  }
  await new Promise<void>((resolve, reject) => {
    chmod(path, 0o600, error => error === null ? resolve() : reject(error))
  })
}
