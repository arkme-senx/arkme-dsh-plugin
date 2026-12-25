import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ArkmePluginError } from './services/service-error.js'

export type ExternalAiLocalConfigTarget = 'claude-code' | 'antigravity'
export type ExternalAiLocalClientTarget = ExternalAiLocalConfigTarget | 'today'

export function isLocalConfigFileTarget(target: ExternalAiLocalClientTarget): target is ExternalAiLocalConfigTarget {
  return target === 'claude-code' || target === 'antigravity'
}

export const EXTERNAL_AI_API_KEY_NAMES: Record<ExternalAiLocalClientTarget, string> = {
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
  today: 'Today AI',
}

const ARKME_BEARER_PATTERN = /^Bearer (arkme_([0-9a-f]{24})_[A-Za-z0-9_-]{43})$/
const KEY_ID_PATTERN = /^[0-9a-f]{24}$/

export interface ExternalAiOwnedKeyRecord {
  keyId: string
  target: ExternalAiLocalConfigTarget
  accountScope: string
  openApiOrigin: string
  createdAt: string
  status: 'creating' | 'active' | 'pending-delete' | 'pending-local-cleanup'
  ownerPid?: number
  replacesKeyId?: string
}

export interface ExternalAiTodayOwnedKeyRecord {
  keyId: string
  target: 'today'
  accountScope: string
  openApiOrigin: string
  createdAt: string
  status: 'creating' | 'active' | 'pending-delete'
  ownerPid?: number
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function resolveLocalMcpConfigPath(
  target: ExternalAiLocalConfigTarget,
  options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; homeDir?: string } = {},
): string {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  if (target === 'claude-code') {
    const configDir = env.CLAUDE_CONFIG_DIR?.trim()
    return pathApi.join(configDir || homeDir, '.claude.json')
  }
  return pathApi.join(homeDir, '.gemini', 'config', 'mcp_config.json')
}

export function resolveOwnedKeyRegistryPath(
  stateDirectory?: string,
  options: { platform?: NodeJS.Platform; homeDir?: string } = {},
): string {
  const platform = options.platform ?? process.platform
  const homeDir = options.homeDir ?? os.homedir()
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const baseDir = stateDirectory?.trim()
    ? stateDirectory.trim()
    : pathApi.join(homeDir, '.arkme-dsh', 'external-ai')
  return pathApi.join(baseDir, 'external-ai-owned-keys.json')
}

/**
 * Keep Today AI ownership records in a dedicated sibling registry file so older plugin / Core
 * builds that strictly allow only 'claude-code' | 'antigravity' in external-ai-owned-keys.json
 * never reject existing local-config ownership records during mixed-version runs or rollbacks.
 */
export function deriveTodayOwnedKeyRegistryPath(localRegistryPath: string): string {
  const usesWin32 = /^[A-Za-z]:\\/.test(localRegistryPath) || localRegistryPath.includes('\\')
  const pathApi = usesWin32 ? path.win32 : path.posix
  const dir = pathApi.dirname(localRegistryPath)
  const base = pathApi.basename(localRegistryPath)
  const sibling = base === 'external-ai-owned-keys.json'
    ? 'external-ai-today-owned-keys.json'
    : `${base}.today.json`
  return pathApi.join(dir, sibling)
}

export type ManagedLocalMcpEntryState =
  | { kind: 'absent' }
  | { kind: 'managed'; keyId?: string }
  | { kind: 'custom' }

export function inspectManagedLocalMcpEntry(
  entry: unknown,
  target: ExternalAiLocalConfigTarget,
  expectedMcpUrl: string,
  ownedKeyIdsForScope: ReadonlySet<string>,
): ManagedLocalMcpEntryState {
  if (entry === undefined) return { kind: 'absent' }
  if (!isPlainRecord(entry)) return { kind: 'custom' }

  const keys = Object.keys(entry)
  let rawUrl: unknown
  if (target === 'claude-code') {
    if (keys.some(key => key !== 'type' && key !== 'url' && key !== 'headers')) return { kind: 'custom' }
    if (entry.type !== 'http') return { kind: 'custom' }
    rawUrl = entry.url
  } else {
    if (keys.some(key => key !== 'serverUrl' && key !== 'url' && key !== 'headers')) return { kind: 'custom' }
    if (entry.serverUrl !== undefined && entry.url !== undefined) return { kind: 'custom' }
    rawUrl = entry.serverUrl ?? entry.url
  }

  if (typeof rawUrl !== 'string' || rawUrl.trim() !== expectedMcpUrl) return { kind: 'custom' }

  if (entry.headers === undefined) return { kind: 'managed' }
  if (!isPlainRecord(entry.headers)) return { kind: 'custom' }
  const headerKeys = Object.keys(entry.headers)
  if (headerKeys.length === 0) return { kind: 'managed' }
  if (headerKeys.length !== 1 || headerKeys[0] !== 'Authorization') return { kind: 'custom' }
  const auth = entry.headers.Authorization
  if (typeof auth !== 'string') return { kind: 'custom' }
  const match = ARKME_BEARER_PATTERN.exec(auth.trim())
  if (!match) return { kind: 'custom' }
  const keyId = match[2]!
  // Only a key minted by this feature for the exact same (accountScope, openApiOrigin, target) is treated as managed.
  if (!ownedKeyIdsForScope.has(keyId)) return { kind: 'custom' }
  return { kind: 'managed', keyId }
}

function parseRootDocument(rawContent: string | null): Record<string, unknown> {
  if (rawContent === null || rawContent.trim() === '') return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(rawContent)
  } catch {
    throw new ArkmePluginError('external-ai-config-invalid', '本地 MCP 配置文件不是有效 JSON，请先手动检查后再试', false, 409)
  }
  if (!isPlainRecord(parsed)) {
    throw new ArkmePluginError('external-ai-config-invalid', '本地 MCP 配置文件结构无效，请先手动检查后再试', false, 409)
  }
  if (parsed.mcpServers !== undefined && !isPlainRecord(parsed.mcpServers)) {
    throw new ArkmePluginError('external-ai-config-invalid', '本地 MCP 配置中的 mcpServers 字段无效，请先手动检查后再试', false, 409)
  }
  return parsed
}

export function assertLocalMcpConfigWritable(
  rawContent: string | null,
  target: ExternalAiLocalConfigTarget,
  expectedMcpUrl: string,
  ownedKeyIdsForScope: ReadonlySet<string>,
): { previousKeyId?: string } {
  const root = parseRootDocument(rawContent)
  const servers = isPlainRecord(root.mcpServers) ? root.mcpServers : {}
  const state = inspectManagedLocalMcpEntry(servers.jotmo, target, expectedMcpUrl, ownedKeyIdsForScope)
  if (state.kind === 'custom') {
    const label = EXTERNAL_AI_API_KEY_NAMES[target]
    throw new ArkmePluginError(
      'external-ai-config-exists',
      `${label} 中已存在自定义或非当前账号/环境的 jotmo 配置，为避免覆盖原有设置未自动替换，请先手动检查或解除旧授权。`,
      false,
      409,
    )
  }
  return state.kind === 'managed' && state.keyId ? { previousKeyId: state.keyId } : {}
}

export function planLocalMcpConfigWrite(
  rawContent: string | null,
  target: ExternalAiLocalConfigTarget,
  mcpUrl: string,
  apiKey: string,
  ownedKeyIdsForScope: ReadonlySet<string>,
): { content: string; previousKeyId?: string } {
  const { previousKeyId } = assertLocalMcpConfigWritable(rawContent, target, mcpUrl, ownedKeyIdsForScope)
  const root = parseRootDocument(rawContent)
  const servers = isPlainRecord(root.mcpServers) ? { ...root.mcpServers } : {}
  servers.jotmo = target === 'claude-code'
    ? { type: 'http', url: mcpUrl, headers: { Authorization: `Bearer ${apiKey}` } }
    : { serverUrl: mcpUrl, headers: { Authorization: `Bearer ${apiKey}` } }
  return {
    content: `${JSON.stringify({ ...root, mcpServers: servers }, null, 2)}\n`,
    ...(previousKeyId ? { previousKeyId } : {}),
  }
}

export function planLocalMcpConfigRemoval(
  rawContent: string | null,
  target: ExternalAiLocalConfigTarget,
  expectedMcpUrl: string,
  revokedKeyId: string,
): string | null {
  if (rawContent === null || rawContent.trim() === '') return null
  const parsed = parseRootDocument(rawContent)
  if (!isPlainRecord(parsed.mcpServers)) return null
  const state = inspectManagedLocalMcpEntry(parsed.mcpServers.jotmo, target, expectedMcpUrl, new Set([revokedKeyId]))
  if (state.kind !== 'managed' || state.keyId !== revokedKeyId) return null
  const servers = { ...parsed.mcpServers }
  delete servers.jotmo
  return `${JSON.stringify({ ...parsed, mcpServers: servers }, null, 2)}\n`
}

export function parseOwnedKeyRegistryStrict(rawContent: string | null): ExternalAiOwnedKeyRecord[] {
  // Only ENOENT (null) represents a legitimately absent registry; an existing empty/whitespace file is truncated/corrupt.
  if (rawContent === null) return []
  if (rawContent.trim() === '') {
    throw new ArkmePluginError('external-ai-registry-corrupt', '本机外部 AI 凭据登记文件为空或已损坏，已保留原文件未覆盖', false, 500)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawContent)
  } catch {
    throw new ArkmePluginError('external-ai-registry-corrupt', '本机外部 AI 凭据登记文件损坏，已保留原文件未覆盖', false, 500)
  }
  if (!isPlainRecord(parsed) || !Array.isArray(parsed.records)) {
    throw new ArkmePluginError('external-ai-registry-corrupt', '本机外部 AI 凭据登记文件结构无效，已保留原文件未覆盖', false, 500)
  }
  const out: ExternalAiOwnedKeyRecord[] = []
  for (const item of parsed.records) {
    if (!isPlainRecord(item)
      || typeof item.keyId !== 'string' || !KEY_ID_PATTERN.test(item.keyId)
      || (item.target !== 'claude-code' && item.target !== 'antigravity')
      || typeof item.accountScope !== 'string' || item.accountScope.trim() === ''
      || typeof item.openApiOrigin !== 'string' || item.openApiOrigin.trim() === ''
      || typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt))) {
      throw new ArkmePluginError('external-ai-registry-corrupt', '本机外部 AI 凭据登记条目无效，已保留原文件未覆盖', false, 500)
    }
    const status = item.status === 'creating' || item.status === 'pending-delete' || item.status === 'pending-local-cleanup'
      ? item.status
      : item.status === 'active' ? 'active' : undefined
    if (status === undefined) {
      throw new ArkmePluginError('external-ai-registry-corrupt', '本机外部 AI 凭据登记状态无效，已保留原文件未覆盖', false, 500)
    }
    if (item.ownerPid !== undefined && (typeof item.ownerPid !== 'number' || !Number.isSafeInteger(item.ownerPid) || item.ownerPid <= 0)) {
      throw new ArkmePluginError('external-ai-registry-corrupt', '本机外部 AI 凭据登记进程标识无效，已保留原文件未覆盖', false, 500)
    }
    if (item.replacesKeyId !== undefined && (typeof item.replacesKeyId !== 'string' || !KEY_ID_PATTERN.test(item.replacesKeyId))) {
      throw new ArkmePluginError('external-ai-registry-corrupt', '本机外部 AI 凭据替换关联无效，已保留原文件未覆盖', false, 500)
    }
    out.push({
      keyId: item.keyId,
      target: item.target,
      accountScope: item.accountScope,
      openApiOrigin: item.openApiOrigin,
      createdAt: item.createdAt,
      status,
      ...(item.ownerPid !== undefined ? { ownerPid: item.ownerPid } : {}),
      ...(item.replacesKeyId !== undefined ? { replacesKeyId: item.replacesKeyId } : {}),
    })
  }
  return out
}

export function parseOwnedKeyRegistry(rawContent: string | null): ExternalAiOwnedKeyRecord[] {
  try {
    return parseOwnedKeyRegistryStrict(rawContent)
  } catch {
    return []
  }
}

export function serializeOwnedKeyRegistry(records: readonly ExternalAiOwnedKeyRecord[]): string {
  return `${JSON.stringify({ schemaVersion: 1, records }, null, 2)}\n`
}

export function parseTodayOwnedKeyRegistryStrict(rawContent: string | null): ExternalAiTodayOwnedKeyRecord[] {
  if (rawContent === null) return []
  if (rawContent.trim() === '') {
    throw new ArkmePluginError('external-ai-registry-corrupt', 'Today AI 凭据登记文件为空或已损坏，已保留原文件未覆盖', false, 500)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawContent)
  } catch {
    throw new ArkmePluginError('external-ai-registry-corrupt', 'Today AI 凭据登记文件损坏，已保留原文件未覆盖', false, 500)
  }
  if (!isPlainRecord(parsed) || !Array.isArray(parsed.records)) {
    throw new ArkmePluginError('external-ai-registry-corrupt', 'Today AI 凭据登记文件结构无效，已保留原文件未覆盖', false, 500)
  }
  const out: ExternalAiTodayOwnedKeyRecord[] = []
  for (const item of parsed.records) {
    if (!isPlainRecord(item)
      || typeof item.keyId !== 'string' || !KEY_ID_PATTERN.test(item.keyId)
      || item.target !== 'today'
      || typeof item.accountScope !== 'string' || item.accountScope.trim() === ''
      || typeof item.openApiOrigin !== 'string' || item.openApiOrigin.trim() === ''
      || typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt))) {
      throw new ArkmePluginError('external-ai-registry-corrupt', 'Today AI 凭据登记条目无效，已保留原文件未覆盖', false, 500)
    }
    const status = item.status === 'creating' || item.status === 'pending-delete' || item.status === 'active'
      ? item.status : undefined
    if (status === undefined) {
      throw new ArkmePluginError('external-ai-registry-corrupt', 'Today AI 凭据登记状态无效，已保留原文件未覆盖', false, 500)
    }
    if (item.ownerPid !== undefined && (typeof item.ownerPid !== 'number' || !Number.isSafeInteger(item.ownerPid) || item.ownerPid <= 0)) {
      throw new ArkmePluginError('external-ai-registry-corrupt', 'Today AI 凭据登记进程标识无效，已保留原文件未覆盖', false, 500)
    }
    out.push({
      keyId: item.keyId,
      target: 'today',
      accountScope: item.accountScope,
      openApiOrigin: item.openApiOrigin,
      createdAt: item.createdAt,
      status,
      ...(item.ownerPid !== undefined ? { ownerPid: item.ownerPid } : {}),
    })
  }
  return out
}

export function parseTodayOwnedKeyRegistry(rawContent: string | null): ExternalAiTodayOwnedKeyRecord[] {
  try {
    return parseTodayOwnedKeyRegistryStrict(rawContent)
  } catch {
    return []
  }
}

export function serializeTodayOwnedKeyRegistry(records: readonly ExternalAiTodayOwnedKeyRecord[]): string {
  return `${JSON.stringify({ schemaVersion: 1, records }, null, 2)}\n`
}

export async function readLocalTextFile(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf8')
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'ENOENT') {
      return null
    }
    throw new ArkmePluginError('external-ai-config-io', '无法读取本地 MCP 配置文件，请检查文件权限后重试', false, 500)
  }
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  if (pid === process.pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'EPERM')
  }
}

function throwIfLockAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权已取消，请重试', true, 499)
  }
}

async function waitForLockRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
  throwIfLockAborted(signal)
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(new ArkmePluginError('external-ai-unavailable', '外部 AI 授权已取消，请重试', true, 499))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    ;(timer as unknown as { unref?: () => void }).unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

const inProcessLockQueues = new Map<string, Promise<void>>()

function isHardlinkUnsupportedError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined
  return code === 'EPERM' || code === 'ENOSYS' || code === 'EXDEV' || code === 'ENOTSUP' || code === 'EOPNOTSUPP'
}

async function waitForInProcessLockTurn(
  lockPath: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ releaseTurn: () => void; deadline: number }> {
  const deadline = Date.now() + timeoutMs
  if (signal?.aborted) {
    throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权已取消，请重试', true, 499)
  }
  const previous = inProcessLockQueues.get(lockPath)
  let releaseGate!: () => void
  const gate = new Promise<void>(resolve => { releaseGate = resolve })
  const chained = (previous ?? Promise.resolve()).then(() => gate)
  inProcessLockQueues.set(lockPath, chained)
  let released = false
  const releaseTurn = () => {
    if (released) return
    released = true
    releaseGate()
    if (inProcessLockQueues.get(lockPath) === chained) {
      inProcessLockQueues.delete(lockPath)
    }
  }
  if (previous !== undefined) {
    let onAbort: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        const remaining = Math.max(0, deadline - Date.now())
        timer = setTimeout(() => {
          reject(new ArkmePluginError('external-ai-busy', '另一个外部 AI 连接或对账任务正在进行中，请稍后重试', true, 409))
        }, remaining)
        ;(timer as unknown as { unref?: () => void }).unref?.()
        if (signal) {
          onAbort = () => {
            reject(new ArkmePluginError('external-ai-unavailable', '外部 AI 授权已取消，请重试', true, 499))
          }
          signal.addEventListener('abort', onAbort, { once: true })
        }
        void previous.then(resolve, resolve)
      })
    } catch (error) {
      releaseTurn()
      throw error
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      if (onAbort && signal) signal.removeEventListener('abort', onAbort)
    }
  }
  return { releaseTurn, deadline }
}

async function tryWriteLockFileAtomically(lockPath: string, payload: string, token: string): Promise<'acquired' | 'exists'> {
  const tempPath = `${lockPath}.${token}.tmp`
  try {
    await fs.writeFile(tempPath, payload, { encoding: 'utf8', mode: 0o600 })
    if (process.platform !== 'win32') {
      await fs.chmod(tempPath, 0o600).catch(() => undefined)
    }
    try {
      await fs.link(tempPath, lockPath)
      return 'acquired'
    } catch (linkError) {
      const code = linkError && typeof linkError === 'object' && 'code' in linkError ? (linkError as { code?: unknown }).code : undefined
      if (code === 'EEXIST') return 'exists'
      if (!isHardlinkUnsupportedError(linkError)) throw linkError
      // Fallback only on platforms/filesystems without hardlink support.
      try {
        const handle = await fs.open(lockPath, 'wx', 0o600)
        try {
          await handle.writeFile(payload, 'utf8')
        } finally {
          await handle.close()
        }
        return 'acquired'
      } catch (openError) {
        const openCode = openError && typeof openError === 'object' && 'code' in openError ? (openError as { code?: unknown }).code : undefined
        if (openCode === 'EEXIST') return 'exists'
        throw openError
      }
    }
  } finally {
    await fs.unlink(tempPath).catch(() => undefined)
  }
}

async function tryReclaimLockUnderGuard(
  lockPath: string,
  observed: { kind: 'dead'; pid: number; token?: unknown } | { kind: 'corrupt'; mtimeMs?: number },
  staleMs: number,
  checkAlive: (pid: number) => boolean,
): Promise<boolean> {
  const recoverPath = `${lockPath}.recover`
  const recoverToken = randomUUID()
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined
  try {
    handle = await fs.open(recoverPath, 'wx', 0o600)
    await handle.writeFile(JSON.stringify({ pid: process.pid, token: recoverToken, at: Date.now() }), 'utf8')
    await handle.close()
    handle = undefined
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined
    if (code !== 'EEXIST') return false
    // Reclaim an abandoned recovery guard only if its owner exited or it is strictly older than staleMs.
    try {
      const rawGuard = await fs.readFile(recoverPath, 'utf8')
      const parsedGuard = JSON.parse(rawGuard) as { pid?: unknown; at?: unknown }
      const guardPid = typeof parsedGuard.pid === 'number' && Number.isSafeInteger(parsedGuard.pid) && parsedGuard.pid > 0
        ? parsedGuard.pid : undefined
      const guardAt = typeof parsedGuard.at === 'number' && Number.isFinite(parsedGuard.at) ? parsedGuard.at : undefined
      const guardDead = guardPid !== undefined && !checkAlive(guardPid)
      const guardExpired = guardAt !== undefined ? Date.now() - guardAt > staleMs : (await fs.stat(recoverPath)).mtimeMs < Date.now() - staleMs
      if (guardDead || guardExpired) {
        await fs.unlink(recoverPath).catch(() => undefined)
      }
    } catch {
      try {
        const stat = await fs.stat(recoverPath)
        if (Date.now() - stat.mtimeMs > staleMs) {
          await fs.unlink(recoverPath).catch(() => undefined)
        }
      } catch {
        // Already removed.
      }
    }
    return false
  }

  try {
    // Re-read and verify lock identity under the recovery guard so we NEVER unlink a newly acquired holder's lock.
    let shouldUnlink = false
    try {
      const raw = await fs.readFile(lockPath, 'utf8')
      if (observed.kind === 'dead') {
        const parsed = JSON.parse(raw) as { pid?: unknown; token?: unknown }
        if (
          parsed.pid === observed.pid
          && parsed.token === observed.token
          && !checkAlive(observed.pid)
        ) {
          shouldUnlink = true
        }
      } else {
        // Previously unparseable; if now valid JSON with live PID, do not touch it.
        const parsed = JSON.parse(raw) as { pid?: unknown; at?: unknown }
        const ownerPid = typeof parsed.pid === 'number' && Number.isSafeInteger(parsed.pid) && parsed.pid > 0
          ? parsed.pid : undefined
        const lockedAt = typeof parsed.at === 'number' && Number.isFinite(parsed.at) ? parsed.at : undefined
        if (ownerPid === undefined && (lockedAt === undefined || Date.now() - lockedAt > staleMs)) {
          shouldUnlink = true
        }
      }
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined
      if (code === 'ENOENT') return true
      if (observed.kind === 'corrupt') {
        try {
          const stat = await fs.stat(lockPath)
          if (Date.now() - stat.mtimeMs > staleMs && (observed.mtimeMs === undefined || stat.mtimeMs === observed.mtimeMs)) {
            shouldUnlink = true
          }
        } catch {
          return true
        }
      }
    }
    if (shouldUnlink) {
      await fs.unlink(lockPath).catch(() => undefined)
      return true
    }
    return false
  } finally {
    try {
      const current = JSON.parse(await fs.readFile(recoverPath, 'utf8')) as { token?: unknown }
      if (current.token === recoverToken) {
        await fs.unlink(recoverPath).catch(() => undefined)
      }
    } catch {
      // Recovery guard already gone.
    }
  }
}

export async function acquireOwnedKeyRegistryLock(
  registryPath: string,
  options: { timeoutMs?: number; staleMs?: number; ownerPid?: number; isPidAlive?: (pid: number) => boolean; signal?: AbortSignal; bypassInProcessQueue?: boolean } = {},
): Promise<() => Promise<void>> {
  const lockPath = `${registryPath}.lock`
  const timeoutMs = options.timeoutMs ?? 10_000
  const staleMs = options.staleMs ?? 60_000
  const myPid = options.ownerPid ?? process.pid
  const checkAlive = options.isPidAlive ?? isProcessAlive
  const signal = options.signal
  const dir = path.dirname(lockPath)
  throwIfLockAborted(signal)
  const queueSlot = options.bypassInProcessQueue
    ? { releaseTurn: () => undefined, deadline: Date.now() + timeoutMs }
    : await waitForInProcessLockTurn(lockPath, timeoutMs, signal)
  const { releaseTurn, deadline } = queueSlot
  try {
    await fs.mkdir(dir, { recursive: true })
    while (true) {
      throwIfLockAborted(signal)
      const token = randomUUID()
      const payload = JSON.stringify({ pid: myPid, token, at: Date.now() })
      let result: 'acquired' | 'exists'
      try {
        result = await tryWriteLockFileAtomically(lockPath, payload, token)
      } catch {
        throw new ArkmePluginError('external-ai-config-io', '无法获取本机外部 AI 登记文件锁，请稍后重试', true, 503)
      }
      if (result === 'acquired') {
        let releasePromise: Promise<void> | undefined
        return () => {
          if (releasePromise !== undefined) return releasePromise
          releasePromise = (async () => {
            try {
              // Verify lock token ownership before unlinking so a delayed release can never delete another holder's lock.
              const current = JSON.parse(await fs.readFile(lockPath, 'utf8')) as { token?: unknown }
              if (current.token === token) {
                await fs.unlink(lockPath)
              }
            } catch {
              // Lock already gone or unreadable.
            } finally {
              releaseTurn()
            }
          })()
          return releasePromise
        }
      }

      let reclaimed = false
      try {
        const raw = await fs.readFile(lockPath, 'utf8')
        const parsed = JSON.parse(raw) as { pid?: unknown; token?: unknown; at?: unknown }
        const ownerPid = typeof parsed.pid === 'number' && Number.isSafeInteger(parsed.pid) && parsed.pid > 0
          ? parsed.pid : undefined
        const lockedAt = typeof parsed.at === 'number' && Number.isFinite(parsed.at) ? parsed.at : undefined
        // NEVER evict a lock whose owner PID is still alive — only reclaim under `.recover` guard when owner exited
        // or the lock file is malformed without a valid PID and older than staleMs.
        if (ownerPid !== undefined && !checkAlive(ownerPid)) {
          reclaimed = await tryReclaimLockUnderGuard(lockPath, { kind: 'dead', pid: ownerPid, token: parsed.token }, staleMs, checkAlive)
        } else if (ownerPid === undefined && (lockedAt === undefined || Date.now() - lockedAt > staleMs)) {
          reclaimed = await tryReclaimLockUnderGuard(lockPath, { kind: 'corrupt' }, staleMs, checkAlive)
        }
      } catch {
        try {
          const stat = await fs.stat(lockPath)
          if (Date.now() - stat.mtimeMs > staleMs) {
            reclaimed = await tryReclaimLockUnderGuard(lockPath, { kind: 'corrupt', mtimeMs: stat.mtimeMs }, staleMs, checkAlive)
          }
        } catch {
          continue
        }
      }
      if (reclaimed) continue
      if (Date.now() >= deadline) {
        throw new ArkmePluginError('external-ai-busy', '另一个外部 AI 连接或对账任务正在进行中，请稍后重试', true, 409)
      }
      await waitForLockRetry(Math.min(25, Math.max(1, deadline - Date.now())), signal)
    }
  } catch (error) {
    releaseTurn()
    throw error
  }
}

export async function writeLocalTextFileAtomic(
  filePath: string,
  content: string,
  options?: { beforeCommit?: () => void | Promise<void> },
): Promise<void> {
  const dir = path.dirname(filePath)
  const tempPath = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${Date.now()}.${randomUUID()}`)
  try {
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(tempPath, content, { encoding: 'utf8', mode: 0o600 })
    if (process.platform !== 'win32') {
      await fs.chmod(tempPath, 0o600)
    }
    await options?.beforeCommit?.()
    await fs.rename(tempPath, filePath)
  } catch (error) {
    await fs.unlink(tempPath).catch(() => undefined)
    if (error instanceof ArkmePluginError) throw error
    throw new ArkmePluginError('external-ai-config-io', '无法写入本地 MCP 配置文件，请检查文件权限后重试', false, 500)
  }
}

export interface ClipboardCommandCandidate {
  command: string
  args: readonly string[]
}

export function clipboardCommandCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): ClipboardCommandCandidate[] {
  if (platform === 'darwin') {
    return [
      { command: '/usr/bin/pbcopy', args: [] },
      { command: 'pbcopy', args: [] },
    ]
  }
  if (platform === 'win32') {
    const systemRoot = env.SystemRoot?.trim()
    return [
      ...(systemRoot ? [{ command: path.win32.join(systemRoot, 'System32', 'clip.exe'), args: [] }] : []),
      { command: 'clip.exe', args: [] },
    ]
  }
  const candidates: ClipboardCommandCandidate[] = []
  if (env.WAYLAND_DISPLAY?.trim()) {
    candidates.push({ command: 'wl-copy', args: [] })
  }
  candidates.push(
    { command: 'xclip', args: ['-selection', 'clipboard'] },
    { command: 'xsel', args: ['--clipboard', '--input'] },
  )
  return candidates
}

/** Write a secret strictly over stdin (never argv/env/logs) so it never crosses into the browser renderer. */
export async function writeSystemClipboardText(
  text: string,
  options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<void> {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const timeoutMs = options.timeoutMs ?? 2_500
  const signal = options.signal
  if (signal?.aborted) {
    throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权已取消，请重试', true, 499)
  }
  const candidates = clipboardCommandCandidates(platform, env)

  for (const candidate of candidates) {
    if (signal?.aborted) {
      throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权已取消，请重试', true, 499)
    }
    const ok = await new Promise<boolean>(resolve => {
      let settled = false
      let onAbort: (() => void) | undefined
      const finish = (value: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (onAbort && signal) signal.removeEventListener('abort', onAbort)
        resolve(value)
      }
      let child: ReturnType<typeof spawn>
      try {
        child = spawn(candidate.command, candidate.args, {
          env,
          shell: false,
          stdio: ['pipe', 'ignore', 'ignore'],
          windowsHide: true,
        })
      } catch {
        resolve(false)
        return
      }
      const timer = setTimeout(() => {
        try { child.kill() } catch { /* ignore */ }
        finish(false)
      }, timeoutMs)
      timer.unref?.()
      if (signal) {
        onAbort = () => {
          try { child.kill() } catch { /* ignore */ }
          finish(false)
        }
        if (signal.aborted) {
          onAbort()
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }
      child.once('error', () => finish(false))
      child.once('exit', code => finish(code === 0))
      child.stdin?.on('error', () => finish(false))
      child.stdin?.end(text, 'utf8')
    })
    if (signal?.aborted) {
      throw new ArkmePluginError('external-ai-unavailable', '外部 AI 授权已取消，请重试', true, 499)
    }
    if (ok) return
  }

  throw new ArkmePluginError('external-ai-clipboard-failed', '无法将专属连接密钥写入系统剪贴板，请检查系统权限后重试', true, 500)
}
