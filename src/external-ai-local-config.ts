import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ArkmePluginError } from './services/service-error.js'

export type ExternalAiLocalClientTarget = 'claude-code' | 'antigravity'

export const EXTERNAL_AI_API_KEY_NAMES: Record<ExternalAiLocalClientTarget, string> = {
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
}

const ARKME_BEARER_PATTERN = /^Bearer (arkme_([0-9a-f]{24})_[A-Za-z0-9_-]{43})$/
const KEY_ID_PATTERN = /^[0-9a-f]{24}$/

export interface ExternalAiOwnedKeyRecord {
  keyId: string
  target: ExternalAiLocalClientTarget
  accountScope: string
  openApiOrigin: string
  createdAt: string
  status: 'creating' | 'active' | 'pending-delete' | 'pending-local-cleanup'
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function resolveLocalMcpConfigPath(
  target: ExternalAiLocalClientTarget,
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

export type ManagedLocalMcpEntryState =
  | { kind: 'absent' }
  | { kind: 'managed'; keyId?: string }
  | { kind: 'custom' }

export function inspectManagedLocalMcpEntry(
  entry: unknown,
  target: ExternalAiLocalClientTarget,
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
  target: ExternalAiLocalClientTarget,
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
  target: ExternalAiLocalClientTarget,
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
  target: ExternalAiLocalClientTarget,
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

export function parseOwnedKeyRegistry(rawContent: string | null): ExternalAiOwnedKeyRecord[] {
  if (rawContent === null || rawContent.trim() === '') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(rawContent)
  } catch {
    return []
  }
  if (!isPlainRecord(parsed) || !Array.isArray(parsed.records)) return []
  const out: ExternalAiOwnedKeyRecord[] = []
  for (const item of parsed.records) {
    if (!isPlainRecord(item)) continue
    if (typeof item.keyId !== 'string' || !KEY_ID_PATTERN.test(item.keyId)) continue
    if (item.target !== 'claude-code' && item.target !== 'antigravity') continue
    if (typeof item.accountScope !== 'string' || item.accountScope.trim() === '') continue
    if (typeof item.openApiOrigin !== 'string' || item.openApiOrigin.trim() === '') continue
    if (typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt))) continue
    const status = item.status === 'creating' || item.status === 'pending-delete' || item.status === 'pending-local-cleanup'
      ? item.status : 'active'
    out.push({
      keyId: item.keyId,
      target: item.target,
      accountScope: item.accountScope,
      openApiOrigin: item.openApiOrigin,
      createdAt: item.createdAt,
      status,
    })
  }
  return out
}

export function serializeOwnedKeyRegistry(records: readonly ExternalAiOwnedKeyRecord[]): string {
  return `${JSON.stringify({ schemaVersion: 1, records }, null, 2)}\n`
}

export function readLocalTextFile(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf8')
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'ENOENT') {
      return null
    }
    throw new ArkmePluginError('external-ai-config-io', '无法读取本地 MCP 配置文件，请检查文件权限后重试', false, 500)
  }
}

export function writeLocalTextFileAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath)
  const tempPath = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${Date.now()}`)
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o600 })
    if (process.platform !== 'win32') {
      fs.chmodSync(tempPath, 0o600)
    }
    fs.renameSync(tempPath, filePath)
  } catch {
    try { fs.unlinkSync(tempPath) } catch { /* ignore cleanup failure */ }
    throw new ArkmePluginError('external-ai-config-io', '无法写入本地 MCP 配置文件，请检查文件权限后重试', false, 500)
  }
}
