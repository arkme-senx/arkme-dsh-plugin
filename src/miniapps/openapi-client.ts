// PARITY_SPEC: docs/feature-parity/external-agent-miniapp-open-platform.md (跨端对齐必读：miniapps:author 最小权限 OAuth、并发刷新锁与预签名 PUT 头隔离)
import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { packMiniAppDirectoryToZip, type MiniAppDerivedFromInput, type MiniAppPublishChannel } from './publisher.js'
import { applyDeterministicManifestFixes, applyMobileViewportFixes } from './self-heal.js'
import { verifyMiniAppDirectory } from './validator.js'

export const DEFAULT_JOTMO_OPENAPI_BASE_URL = 'https://openapi.jotmo.cc'
export const JOTMO_MINIAPP_OAUTH_SCOPE = 'miniapps:author'
export const JOTMO_MINIAPP_OAUTH_CLIENT_NAME = 'Jotmo MiniApp CLI'

export interface StoredOAuthCredentials {
  base_url: string
  client_id: string
  access_token: string
  refresh_token: string
  scope: string
  expires_at: number
}

export interface JotmoOpenAPIClientOptions {
  baseUrl?: string
  apiKey?: string
  credentialsPath?: string
  fetchImpl?: typeof fetch
}

export function defaultCredentialsPath(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim()
  const baseDir = xdg || path.join(os.homedir(), '.config')
  return path.join(baseDir, 'jotmo-miniapp', 'auth.json')
}

export function normalizeBaseUrl(raw?: string): string {
  const value = (raw || process.env.JOTMO_OPENAPI_BASE_URL || DEFAULT_JOTMO_OPENAPI_BASE_URL).trim().replace(/\/+$/, '')
  const parsed = new URL(value)
  const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error(`Refusing insecure OpenAPI base URL: ${value}`)
  }
  return parsed.origin
}

function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function generatePKCE(): { verifier: string; challenge: string } {
  const verifier = base64Url(randomBytes(32))
  const challenge = base64Url(createHash('sha256').update(verifier).digest())
  return { verifier, challenge }
}

function openExternalUrl(url: string): void {
  const platform = process.platform
  const cmd = platform === 'darwin' ? 'open' : platform === 'win32' ? 'cmd' : 'xdg-open'
  const args = platform === 'win32' ? ['/c', 'start', '', url] : [url]
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' })
    child.on('error', () => {
      // Non-fatal (e.g. headless Linux container without xdg-open): caller prints URL to stderr.
    })
    child.unref()
  } catch {
    // Non-fatal: caller prints URL so user can open manually.
  }
}

export function readStoredCredentials(filePath: string): StoredOAuthCredentials | null {
  if (!existsSync(filePath)) return null
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<StoredOAuthCredentials>
    if (!parsed.base_url || !parsed.client_id || !parsed.access_token || !parsed.refresh_token) {
      return null
    }
    return {
      base_url: parsed.base_url,
      client_id: parsed.client_id,
      access_token: parsed.access_token,
      refresh_token: parsed.refresh_token,
      scope: parsed.scope || JOTMO_MINIAPP_OAUTH_SCOPE,
      expires_at: typeof parsed.expires_at === 'number' ? parsed.expires_at : 0,
    }
  } catch {
    return null
  }
}

export function writeStoredCredentials(filePath: string, creds: StoredOAuthCredentials): void {
  const dir = path.dirname(filePath)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(tmpPath, JSON.stringify(creds, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  try {
    chmodSync(tmpPath, 0o600)
  } catch {
    // Windows fallback
  }
  renameSync(tmpPath, filePath)
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    return code === 'EPERM'
  }
}

interface LockMeta {
  owner?: string
  pid?: number
}

function readLockMeta(lockPath: string): LockMeta | null {
  try {
    return JSON.parse(readFileSync(lockPath, 'utf8')) as LockMeta
  } catch {
    return null
  }
}

async function withCredentialFileLock<T>(
  credentialsPath: string,
  fn: () => Promise<T>,
  options?: { acquireTimeoutMs?: number; staleThresholdMs?: number; heartbeatMs?: number },
): Promise<T> {
  const lockPath = `${credentialsPath}.lock`
  const acquireTimeoutMs = options?.acquireTimeoutMs ?? 15_000
  const staleThresholdMs = options?.staleThresholdMs ?? 15_000
  const heartbeatMs = options?.heartbeatMs ?? Math.max(50, Math.min(2_000, Math.floor(staleThresholdMs / 4)))
  const myOwner = `${process.pid}-${randomBytes(8).toString('hex')}`

  mkdirSync(path.dirname(credentialsPath), { recursive: true, mode: 0o700 })
  let fd: number | undefined
  const deadline = Date.now() + acquireTimeoutMs
  while (Date.now() < deadline) {
    try {
      fd = openSync(lockPath, 'wx', 0o600)
      writeSync(fd, JSON.stringify({ owner: myOwner, pid: process.pid, ts: Date.now() }))
      break
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code !== 'EEXIST') throw err
      try {
        const st = statSync(lockPath)
        const ageMs = Date.now() - st.mtimeMs
        const meta = readLockMeta(lockPath)
        const ownerDead = typeof meta?.pid === 'number' && !isProcessAlive(meta.pid)
        if ((ownerDead && ageMs > 500) || ageMs > Math.max(staleThresholdMs * 2, 30_000)) {
          // Only reclaim if the same stale lock is still in place (best-effort CAS by owner).
          const current = readLockMeta(lockPath)
          if (!meta?.owner || current?.owner === meta.owner) {
            rmSync(lockPath, { force: true })
          }
          continue
        }
      } catch {
        continue
      }
      await new Promise((r) => setTimeout(r, 40))
    }
  }
  if (fd === undefined) {
    throw new Error('等待本地 OAuth 凭证操作锁超时，请稍后重试。')
  }
  const heartbeat = setInterval(() => {
    try {
      const now = new Date()
      utimesSync(lockPath, now, now)
    } catch {
      // ignore if already releasing
    }
  }, heartbeatMs)
  heartbeat.unref?.()

  try {
    return await fn()
  } finally {
    clearInterval(heartbeat)
    try {
      closeSync(fd)
    } catch {
      // ignore
    }
    // Verify lock ownership before unlinking so a timed-out holder never deletes another holder's lock.
    const current = readLockMeta(lockPath)
    if (current?.owner === myOwner) {
      rmSync(lockPath, { force: true })
    }
  }
}

export function clearStoredCredentials(filePath: string): boolean {
  if (!existsSync(filePath)) return false
  rmSync(filePath, { force: true })
  return true
}

function validatePresignedPutUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl)
  const isLocal = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new Error(`Refusing insecure upload URL protocol: ${parsed.protocol}`)
  }
  return parsed
}

export class JotmoMiniAppOpenAPIClient {
  readonly baseUrl: string
  readonly credentialsPath: string
  private readonly explicitApiKey: string
  private readonly fetchImpl: typeof fetch
  private refreshInFlight: Promise<string> | null = null

  constructor(options: JotmoOpenAPIClientOptions = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl)
    this.credentialsPath = options.credentialsPath ?? defaultCredentialsPath()
    this.explicitApiKey = (options.apiKey ?? process.env.JOTMO_API_KEY ?? '').trim()
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  /**
   * Runs standard OAuth 2.1 + PKCE + Dynamic Client Registration with least-privilege
   * scope `miniapps:author` (zero access to chats, recordings, records, or memories).
   */
  async loginWithOAuth(options?: {
    openBrowser?: boolean
    timeoutMs?: number
    onAuthUrl?: (url: string) => void
  }): Promise<StoredOAuthCredentials> {
    const nonce = randomBytes(12).toString('hex')
    const state = base64Url(randomBytes(18))
    const { verifier, challenge } = generatePKCE()
    const timeoutMs = options?.timeoutMs ?? 180_000

    let resolveCode!: (code: string) => void
    let rejectCode!: (err: Error) => void
    const codePromise = new Promise<string>((resolve, reject) => {
      resolveCode = resolve
      rejectCode = reject
    })

    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
      if (reqUrl.pathname !== `/callback/${nonce}`) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Not Found')
        return
      }
      const errParam = reqUrl.searchParams.get('error')
      const gotState = reqUrl.searchParams.get('state')
      const code = reqUrl.searchParams.get('code')
      if (errParam) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end('<!doctype html><meta charset="utf-8"><h2>授权已取消</h2><p>可以关闭此页面返回终端。</p>')
        rejectCode(new Error(`OAuth authorization denied: ${errParam}`))
        return
      }
      if (gotState !== state || !code) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end('<!doctype html><meta charset="utf-8"><h2>授权参数无效</h2>')
        rejectCode(new Error('OAuth callback state mismatch or missing code'))
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><meta charset="utf-8"><h2>即我小程序创作授权成功</h2><p>已授予最小权限（miniapps:author），请返回终端继续。</p>')
      resolveCode(code)
    })

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })

    try {
      const addr = server.address()
      if (!addr || typeof addr === 'string') {
        throw new Error('Failed to bind local OAuth callback port')
      }
      const redirectUri = `http://127.0.0.1:${addr.port}/callback/${nonce}`

      const regResp = await this.fetchImpl(`${this.baseUrl}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: JOTMO_MINIAPP_OAUTH_CLIENT_NAME,
          token_endpoint_auth_method: 'none',
          redirect_uris: [redirectUri],
        }),
      })
      if (!regResp.ok) {
        throw new Error(`OAuth dynamic client registration failed (HTTP ${regResp.status}): ${await regResp.text()}`)
      }
      const reg = (await regResp.json()) as { client_id?: string }
      if (!reg.client_id) {
        throw new Error('OAuth registration response missing client_id')
      }

      const authUrl = new URL(`${this.baseUrl}/oauth/authorize`)
      authUrl.searchParams.set('client_id', reg.client_id)
      authUrl.searchParams.set('redirect_uri', redirectUri)
      authUrl.searchParams.set('response_type', 'code')
      authUrl.searchParams.set('scope', JOTMO_MINIAPP_OAUTH_SCOPE)
      authUrl.searchParams.set('resource', `${this.baseUrl}/mcp`)
      authUrl.searchParams.set('state', state)
      authUrl.searchParams.set('code_challenge', challenge)
      authUrl.searchParams.set('code_challenge_method', 'S256')

      options?.onAuthUrl?.(authUrl.toString())
      if (options?.openBrowser !== false) {
        openExternalUrl(authUrl.toString())
      }

      const timer = setTimeout(() => {
        rejectCode(new Error(`OAuth login timed out after ${Math.round(timeoutMs / 1000)}s`))
      }, timeoutMs)
      let code: string
      try {
        code = await codePromise
      } finally {
        clearTimeout(timer)
      }

      const form = new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: reg.client_id,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource: `${this.baseUrl}/mcp`,
      })
      const tokenResp = await this.fetchImpl(`${this.baseUrl}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      })
      if (!tokenResp.ok) {
        throw new Error(`OAuth token exchange failed (HTTP ${tokenResp.status}): ${await tokenResp.text()}`)
      }
      const tokens = (await tokenResp.json()) as {
        access_token?: string
        refresh_token?: string
        expires_in?: number
        scope?: string
      }
      if (!tokens.access_token || !tokens.refresh_token) {
        throw new Error('OAuth token response missing access_token or refresh_token')
      }
      const creds: StoredOAuthCredentials = {
        base_url: this.baseUrl,
        client_id: reg.client_id,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        scope: tokens.scope || JOTMO_MINIAPP_OAUTH_SCOPE,
        expires_at: Date.now() + Math.max(60, (tokens.expires_in ?? 3600) - 60) * 1000,
      }
      await withCredentialFileLock(this.credentialsPath, async () => {
        writeStoredCredentials(this.credentialsPath, creds)
      })
      return creds
    } finally {
      server.close()
    }
  }

  async logout(): Promise<{ revoked: boolean; cleared: boolean }> {
    // Wait for any in-flight same-instance refresh so it cannot race and recreate credentials after logout.
    if (this.refreshInFlight) {
      await this.refreshInFlight.catch(() => {})
    }
    return await withCredentialFileLock(this.credentialsPath, async () => {
      const creds = readStoredCredentials(this.credentialsPath)
      let revoked = false
      if (creds && creds.base_url === this.baseUrl) {
        try {
          const form = new URLSearchParams({
            client_id: creds.client_id,
            token: creds.refresh_token,
          })
          const resp = await this.fetchImpl(`${this.baseUrl}/oauth/revoke`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: form.toString(),
            signal: AbortSignal.timeout(10_000),
          })
          revoked = resp.ok
        } catch {
          // Best-effort remote revocation; always clear local credentials.
        }
      }
      const cleared = clearStoredCredentials(this.credentialsPath)
      return { revoked, cleared }
    })
  }

  private async resolveBearerToken(): Promise<{ token: string; authType: 'api_key' | 'oauth' }> {
    if (this.explicitApiKey) {
      return { token: this.explicitApiKey, authType: 'api_key' }
    }
    const creds = readStoredCredentials(this.credentialsPath)
    if (!creds || creds.base_url !== this.baseUrl) {
      throw new Error(
        `尚未登录即我开放平台（${this.baseUrl}）。请先运行 "npx @senguoyun/jotmo-miniapp login" 进行最小权限授权，或设置环境变量 JOTMO_API_KEY。`,
      )
    }
    if (creds.expires_at > Date.now() + 30_000) {
      return { token: creds.access_token, authType: 'oauth' }
    }
    if (!this.refreshInFlight) {
      this.refreshInFlight = this.refreshOAuthTokenLocked().finally(() => {
        this.refreshInFlight = null
      })
    }
    const token = await this.refreshInFlight
    return { token, authType: 'oauth' }
  }

  private async refreshOAuthTokenLocked(): Promise<string> {
    return await withCredentialFileLock(this.credentialsPath, async () => {
      const latest = readStoredCredentials(this.credentialsPath)
      if (!latest || latest.base_url !== this.baseUrl) {
        throw new Error(
          `尚未登录即我开放平台（${this.baseUrl}）。请先运行 "npx @senguoyun/jotmo-miniapp login" 进行最小权限授权，或设置环境变量 JOTMO_API_KEY。`,
        )
      }
      // Another concurrent caller or process may have already rotated tokens while we waited for the lock.
      if (latest.expires_at > Date.now() + 30_000) {
        return latest.access_token
      }
      const form = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: latest.client_id,
        refresh_token: latest.refresh_token,
        resource: `${this.baseUrl}/mcp`,
      })
      const resp = await this.fetchImpl(`${this.baseUrl}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(12_000),
      })
      if (!resp.ok) {
        throw new Error(`OAuth 会话已过期（HTTP ${resp.status}），请重新运行 "npx @senguoyun/jotmo-miniapp login"。`)
      }
      const tokens = (await resp.json()) as {
        access_token?: string
        refresh_token?: string
        expires_in?: number
        scope?: string
      }
      if (!tokens.access_token || !tokens.refresh_token) {
        throw new Error('OAuth refresh response missing tokens')
      }
      const updated: StoredOAuthCredentials = {
        ...latest,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        scope: tokens.scope || latest.scope,
        expires_at: Date.now() + Math.max(60, (tokens.expires_in ?? 3600) - 60) * 1000,
      }
      writeStoredCredentials(this.credentialsPath, updated)
      return updated.access_token
    })
  }

  /**
   * Calls an OpenAPI MCP tool over Stateless Streamable HTTP (`POST /mcp`).
   * Works seamlessly with BOTH OAuth 2.1 (`miniapps:author`) tokens AND API keys (`arkme_...`).
   */
  async callTool<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const { token } = await this.resolveBearerToken()
    const resp = await this.fetchImpl(`${this.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    })
    if (resp.status === 401) {
      throw new Error('认证失败（HTTP 401）：请重新运行 "npx @senguoyun/jotmo-miniapp login" 或检查 JOTMO_API_KEY。')
    }
    if (!resp.ok) {
      throw new Error(`OpenAPI MCP 请求失败（HTTP ${resp.status}）：${(await resp.text()).slice(0, 300)}`)
    }
    const raw = await resp.text()
    let envelope: {
      error?: { code?: number; message?: string }
      result?: {
        isError?: boolean
        structuredContent?: T
        content?: Array<{ type?: string; text?: string }>
      }
    }
    if (raw.trimStart().startsWith('event:') || raw.trimStart().startsWith('data:')) {
      const dataLine = raw
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .filter(Boolean)
        .pop()
      if (!dataLine) throw new Error('Unexpected empty SSE payload from OpenAPI MCP')
      envelope = JSON.parse(dataLine) as typeof envelope
    } else {
      envelope = JSON.parse(raw) as typeof envelope
    }
    if (envelope.error) {
      throw new Error(`MCP JSON-RPC error (${envelope.error.code ?? 'unknown'}): ${envelope.error.message ?? 'request failed'}`)
    }
    const result = envelope.result
    if (!result) {
      throw new Error('Empty MCP tool response')
    }
    if (result.isError) {
      const msg = result.content?.find((c) => c.type === 'text' && c.text)?.text || 'MCP tool returned error'
      throw new Error(msg)
    }
    if (result.structuredContent !== undefined) {
      return result.structuredContent
    }
    const text = result.content?.find((c) => c.type === 'text' && c.text)?.text
    if (text) {
      return JSON.parse(text) as T
    }
    return {} as T
  }

  async whoami(): Promise<Record<string, unknown>> {
    return await this.callTool('get_current_user_profile', {})
  }

  async getContract(): Promise<Record<string, unknown>> {
    return await this.callTool('get_miniapp_development_contract', {})
  }

  async listMiniApps(options?: {
    scope?: 'mine' | 'public' | 'team'
    teamRef?: string
    includeUnpublished?: boolean
    stateFilter?: 'all' | 'published' | 'offline' | 'review' | 'trashed'
    query?: string
    limit?: number
    offset?: number
  }): Promise<Record<string, unknown>> {
    return await this.callTool('query_miniapps', {
      scope: options?.scope ?? 'mine',
      ...(options?.teamRef ? { team_ref: options.teamRef } : {}),
      ...(options?.includeUnpublished ? { include_unpublished: true } : {}),
      ...(options?.stateFilter ? { state_filter: options.stateFilter } : {}),
      ...(options?.query ? { query: options.query } : {}),
      ...(options?.limit ? { limit: options.limit } : {}),
      ...(options?.offset ? { offset: options.offset } : {}),
    })
  }

  async manageLifecycle(options: {
    extensionId: string
    action: 'update_metadata' | 'publish_team' | 'publish_public' | 'unpublish' | 'trash' | 'restore' | 'purge'
    teamRef?: string
    version?: string
    name?: string
    description?: string
    ageRating?: string
    clientMutationId?: string
  }): Promise<Record<string, unknown>> {
    return await this.callTool('manage_miniapp_lifecycle', {
      extension_id: options.extensionId,
      action: options.action,
      ...(options.teamRef ? { team_ref: options.teamRef } : {}),
      ...(options.version ? { version: options.version } : {}),
      ...(options.name ? { name: options.name } : {}),
      ...(options.description !== undefined ? { description: options.description } : {}),
      ...(options.ageRating ? { age_rating: options.ageRating } : {}),
      ...(options.clientMutationId ? { client_mutation_id: options.clientMutationId } : {}),
    })
  }

  async publishDirectory(options: {
    distDir: string
    extensionId?: string
    visibility?: 'private' | 'team'
    channel?: MiniAppPublishChannel
    publisherType?: 'person' | 'team'
    teamRef?: string
    derivedFrom?: MiniAppDerivedFromInput
    changelog?: string
    promptSummary?: string
    autoFixManifest?: boolean
    idempotencyKey?: string
    pollTimeoutMs?: number
  }): Promise<Record<string, unknown>> {
    const absDist = path.resolve(options.distDir)
    if (options.autoFixManifest) {
      const report = verifyMiniAppDirectory(absDist)
      applyMobileViewportFixes(absDist, report)
      const manifestPath = path.join(absDist, 'manifest.json')
      if (!report.ok && existsSync(manifestPath)) {
        applyDeterministicManifestFixes(manifestPath, report)
      }
    }
    const packed = packMiniAppDirectoryToZip(absDist)
    const channel: MiniAppPublishChannel = options.channel ?? (options.visibility === 'team' ? 'draft' : 'stable')
    if (options.visibility === 'team' && channel !== 'draft') {
      throw new Error('团队可见小程序（--visibility team）通过 OpenAPI CLI 更新时仅支持 --channel draft（需同时传入 --id mp-...）')
    }
    if (channel === 'draft' && !options.extensionId) {
      throw new Error('发布预览草稿（channel="draft"）必须指定已存在的 --id mp-...')
    }
    if (options.publisherType === 'team' && !options.teamRef?.trim()) {
      throw new Error('直接创建团队归属小程序（--publisher-type team）必须同时指定 --team-ref <团队引用>')
    }
    const derivedKey = options.derivedFrom
      ? `${options.derivedFrom.parent_extension_id}@${options.derivedFrom.parent_version}`
      : 'root'
    const pubKey = options.publisherType === 'team' ? `team:${options.teamRef?.trim()}` : 'person'
    const seed = options.publisherType === 'team'
      ? `${options.extensionId ?? 'new'}|${channel}|${pubKey}|${derivedKey}|${packed.sourceManifest.version}|${packed.artifactSha256}`
      : `${options.extensionId ?? 'new'}|${channel}|${derivedKey}|${packed.sourceManifest.version}|${packed.artifactSha256}`
    const idempotencyKey = options.idempotencyKey ?? `miniapp-cli-${createHash('sha256').update(seed).digest('hex').slice(0, 32)}`

    const created = await this.callTool<{
      publish_session_id?: string
      extension_id?: string
      version?: string
      visibility?: string
      channel?: string
      status?: string
      idempotent_replay?: boolean
      error_code?: string
      artifact_upload?: {
        url: string
        method: string
        headers?: Record<string, string>
        expires_at: string
      }
    }>('create_miniapp_publish_session', {
      ...(options.extensionId ? { extension_id: options.extensionId } : {}),
      name: packed.sourceManifest.name,
      description: packed.sourceManifest.description,
      version: packed.sourceManifest.version,
      channel,
      ...(options.publisherType === 'team' && options.teamRef?.trim() ? { publisher_type: 'team', team_ref: options.teamRef.trim() } : {}),
      ...(options.changelog ? { changelog: options.changelog } : {}),
      ...(options.derivedFrom ? { derived_from: options.derivedFrom } : {}),
      ...(options.promptSummary ? { prompt_summary: options.promptSummary } : {}),
      artifact_size: packed.artifactSize,
      artifact_sha256: packed.artifactSha256,
      manifest_sha256: packed.manifestSha256,
      idempotency_key: idempotencyKey,
    })

    if (created.error_code) {
      return { ok: false, stage: 'create', ...created }
    }
    if (!created.publish_session_id) {
      throw new Error('create_miniapp_publish_session did not return publish_session_id')
    }

    type ReceiptShape = {
      publish_session_id: string
      extension_id?: string
      version?: string
      status?: string
      execution_state: string
      error_code?: string
      validation_error_code?: string
      validation_error_message?: string
      can_resume?: boolean
      retry_after_millis?: number
      next_step_hint?: string
    }

    const pollIfRunning = async (initial: ReceiptShape): Promise<ReceiptShape> => {
      let current = initial
      const deadline = Date.now() + (options.pollTimeoutMs ?? 30_000)
      while (current.execution_state === 'running' && Date.now() < deadline) {
        const waitMs = Math.max(200, Math.min(3000, current.retry_after_millis ?? 1500))
        await new Promise((r) => setTimeout(r, waitMs))
        current = await this.callTool<ReceiptShape>('get_miniapp_publish_status', {
          publish_session_id: created.publish_session_id!,
        })
      }
      return current
    }

    let receipt: ReceiptShape
    if (created.status === 'uploading') {
      if (!created.artifact_upload?.url) {
        throw new Error('Publish session is uploading but artifact_upload.url is missing')
      }
      validatePresignedPutUrl(created.artifact_upload.url)
      // Security rule: NEVER attach Authorization / API Key / OAuth token to presigned object storage PUT!
      const uploadHeaders: Record<string, string> = {
        'Content-Type': 'application/zip',
        ...(created.artifact_upload.headers ?? {}),
      }
      for (const k of Object.keys(uploadHeaders)) {
        if (k.toLowerCase() === 'authorization') delete uploadHeaders[k]
      }
      const putResp = await this.fetchImpl(created.artifact_upload.url, {
        method: (created.artifact_upload.method || 'PUT').toUpperCase(),
        headers: uploadHeaders,
        body: packed.zipBytes as unknown as BodyInit,
      })
      if (!putResp.ok) {
        throw new Error(`MiniApp ZIP presigned PUT failed (HTTP ${putResp.status})`)
      }
      receipt = await this.callTool<ReceiptShape>('complete_miniapp_publish_session', {
        publish_session_id: created.publish_session_id,
      })
      receipt = await pollIfRunning(receipt)
    } else {
      // Idempotent replay of an already-uploaded/validating/terminal session: inspect durable status first
      // and call resume_miniapp_publish_session (NEVER complete) when recoverable so upload-window expiry
      // does not prematurely expire a resumable validating session.
      receipt = await this.callTool<ReceiptShape>('get_miniapp_publish_status', {
        publish_session_id: created.publish_session_id,
      })
      if (receipt.execution_state === 'running') {
        receipt = await pollIfRunning(receipt)
      }
      if (receipt.status !== 'published' && receipt.can_resume) {
        receipt = await this.callTool<ReceiptShape>('resume_miniapp_publish_session', {
          publish_session_id: created.publish_session_id,
        })
        receipt = await pollIfRunning(receipt)
      }
    }

    const ok = receipt.status === 'published' && receipt.execution_state === 'published'
    return {
      ok,
      ...receipt,
      visibility: created.visibility ?? options.visibility ?? 'private',
      channel: created.channel ?? channel,
      artifact_size: packed.artifactSize,
      artifact_sha256: packed.artifactSha256,
      manifest_sha256: packed.manifestSha256,
    }
  }
}
