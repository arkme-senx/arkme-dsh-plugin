import { readBoundedResponse } from './openapi-mcp/bounded-response.js'
import { ArkmePluginError } from './services/service-error.js'

export type ExternalAiPlatform = 'workbuddy' | 'doubao' | 'claude' | 'unknown'
export type ExternalAiBucket = 'workbuddy' | 'codex' | 'claude' | 'antigravity' | 'today' | 'doubao'
export interface ExternalAiGrant {
  id: string
  platform: ExternalAiPlatform
  approvedAt: string
  clientName?: string
  credentialKind?: 'oauth' | 'api-key'
}
export interface ExternalAiPendingRevoke {
  id: string
  target: 'claude-code' | 'antigravity' | 'today'
  clientName: string
  createdAt: string
}
export interface ExternalAiGrantPage {
  grants: ExternalAiGrant[]
  next?: string
  manageUrl: string
  apiKeyManageUrl?: string
  apiKeyLoadFailed?: boolean
  pendingLocalCleanups?: Array<{ id: string; target: 'claude-code' | 'antigravity' }>
  pendingRevokes?: ExternalAiPendingRevoke[]
  antigravityRemoteStatus?: import('./antigravity-remote-dispatch.js').AntigravityRemoteDispatchStatus
}
export interface ExternalAiRevokeResult {
  revoked: true
  localCleanupFailed?: boolean
  cleanupTarget?: 'claude-code' | 'antigravity'
  registryPersistFailed?: boolean
  displacedRevokePending?: boolean
}
export interface ExternalAiPendingOAuthRequest {
  nickname: string
  scope: string
  platform: ExternalAiPlatform
  clientName?: string
  clientVerified: boolean
  workBuddyMarket: boolean
}
export interface ExternalAiOAuthDecisionResult {
  approved: boolean
  callbackDelivered: boolean
}

const grantId = /^[A-Za-z0-9_-]{43}$/
const apiKeyGrantId = /^apikey:([0-9a-f]{24})$/
const apiKeyIdPattern = /^[0-9a-f]{24}$/
const apiKeyRawPattern = /^arkme_([0-9a-f]{24})_[A-Za-z0-9_-]{43}$/
const controlChars = /[\u0000-\u001f\u007f]/
const managedExternalAiApiKeyNames = new Set(['Claude Code', 'Antigravity', 'Today AI'])

export function assertExternalAiGrantId(value: string): void {
  if (!grantId.test(value)) throw new ArkmePluginError('external-ai-invalid-id', '授权标识无效', false, 400)
}

export function parseExternalAiRevocableId(value: string): { kind: 'oauth'; id: string } | { kind: 'api-key'; keyId: string } {
  const apiKeyMatch = apiKeyGrantId.exec(value)
  if (apiKeyMatch) return { kind: 'api-key', keyId: apiKeyMatch[1]! }
  if (grantId.test(value)) return { kind: 'oauth', id: value }
  throw new ArkmePluginError('external-ai-invalid-id', '授权标识无效', false, 400)
}

export function assertExternalAiLoopbackCallbackPrefix(value: string): string {
  let parsed: URL
  try {
    parsed = new URL(value.trim())
  } catch {
    throw new ArkmePluginError('external-ai-invalid-callback', '回调地址无效', false, 400)
  }
  const host = parsed.hostname
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
  if (parsed.protocol !== 'http:' || !isLoopback || parsed.port === ''
    || parsed.username !== '' || parsed.password !== ''
    || parsed.search !== '' || parsed.hash !== ''
    || !parsed.pathname.startsWith('/callback')) {
    throw new ArkmePluginError('external-ai-invalid-callback', '仅允许本机回环授权回调', false, 400)
  }
  return `${parsed.origin}${parsed.pathname}`
}

export function assertExternalAiOAuthScope(value: string): string {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 64 || controlChars.test(trimmed)) {
    throw new ArkmePluginError('external-ai-invalid-scope', '授权范围无效', false, 400)
  }
  return trimmed
}

function parseClientName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 128 || controlChars.test(trimmed)) return undefined
  return trimmed
}

function parsePlatform(value: unknown): ExternalAiPlatform {
  return value === 'workbuddy' || value === 'doubao' || value === 'claude' ? value : 'unknown'
}

export async function parseExternalAiPendingOAuthRequest(response: Response): Promise<ExternalAiPendingOAuthRequest> {
  try {
    const raw = JSON.parse(await readBoundedResponse(response)) as {
      nickname?: unknown
      scope?: unknown
      platform?: unknown
      client_name?: unknown
      client_verified?: unknown
      workbuddy_market?: unknown
    }
    const nickname = parseClientName(raw.nickname)
    if (!nickname) throw new Error('invalid nickname')
    const scope = typeof raw.scope === 'string' && raw.scope.trim().length > 0 && raw.scope.trim().length <= 64 && !controlChars.test(raw.scope.trim())
      ? raw.scope.trim() : ''
    if (!scope) throw new Error('invalid scope')
    const clientName = parseClientName(raw.client_name)
    return {
      nickname,
      scope,
      platform: parsePlatform(raw.platform),
      ...(clientName ? { clientName } : {}),
      clientVerified: raw.client_verified === true,
      workBuddyMarket: raw.workbuddy_market === true,
    }
  } catch {
    throw new ArkmePluginError('external-ai-contract', '外部 AI 授权请求详情无效', true, 502)
  }
}

export async function parseExternalAiOAuthDecisionRedirect(
  response: Response,
  expectedCallbackPrefix: string,
  approve: boolean,
): Promise<string> {
  try {
    const raw = JSON.parse(await readBoundedResponse(response)) as { redirect?: unknown }
    if (typeof raw.redirect !== 'string' || raw.redirect.length === 0 || raw.redirect.length > 2048) {
      throw new Error('invalid redirect')
    }
    const parsed = new URL(raw.redirect)
    const host = parsed.hostname
    const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
    if (parsed.protocol !== 'http:' || !isLoopback || parsed.port === ''
      || parsed.username !== '' || parsed.password !== ''
      || `${parsed.origin}${parsed.pathname}` !== expectedCallbackPrefix) {
      throw new Error('redirect mismatch')
    }
    if (approve && !parsed.searchParams.get('code')) {
      throw new Error('missing authorization code')
    }
    return parsed.href
  } catch {
    throw new ArkmePluginError('external-ai-contract', '外部 AI 授权回调地址无效', true, 502)
  }
}

export function externalAiGrantBucket(grant: Pick<ExternalAiGrant, 'platform' | 'clientName'>): ExternalAiBucket | undefined {
  if (grant.platform === 'workbuddy' || grant.platform === 'claude' || grant.platform === 'doubao') {
    return grant.platform
  }
  const name = grant.clientName?.trim() ?? ''
  if (/^Codex(?:\s*\(|$)/i.test(name)) return 'codex'
  if (/^Claude Code(?:\s*\(|$)/i.test(name)) return 'claude'
  if (/^(?:Google )?Antigravity(?:\s*\(|$)/i.test(name)) return 'antigravity'
  if (/^Today AI(?:\s*\(|$)/i.test(name)) return 'today'
  return undefined
}

export async function parseExternalAiApiKeyCreateResult(
  response: Response,
  expectedName: string,
): Promise<{ keyId: string; apiKey: string; grant: ExternalAiGrant }> {
  try {
    const envelope = JSON.parse(await readBoundedResponse(response)) as {
      code?: unknown
      data?: { key_id?: unknown; name?: unknown; create_at?: unknown; key?: unknown }
    }
    if (envelope.code !== 200 || !envelope.data || typeof envelope.data !== 'object') {
      throw new Error('invalid envelope')
    }
    const { key_id, name, create_at, key } = envelope.data
    if (typeof key_id !== 'string' || !apiKeyIdPattern.test(key_id)
      || typeof key !== 'string' || apiKeyRawPattern.exec(key)?.[1] !== key_id
      || typeof create_at !== 'number' || !Number.isFinite(create_at) || create_at <= 0) {
      throw new Error('invalid api key payload')
    }
    const clientName = parseClientName(name) ?? expectedName
    return {
      keyId: key_id,
      apiKey: key,
      grant: {
        id: `apikey:${key_id}`,
        platform: 'unknown',
        approvedAt: new Date(create_at).toISOString(),
        clientName,
        credentialKind: 'api-key',
      },
    }
  } catch {
    throw new ArkmePluginError('external-ai-contract', '开放平台密钥创建响应无效', true, 502)
  }
}

export async function parseExternalAiApiKeyDeleteResult(response: Response): Promise<void> {
  try {
    const envelope = JSON.parse(await readBoundedResponse(response)) as { code?: unknown }
    if (envelope.code !== 200) throw new Error('delete failed')
  } catch {
    throw new ArkmePluginError('external-ai-unavailable', '无法确认是否解除连接，请稍后再查看', true, 502)
  }
}

export async function parseExternalAiApiKeyGrantsPage(
  response: Response,
  ownedKeyIds?: ReadonlySet<string>,
): Promise<{ grants: ExternalAiGrant[]; nextCursor: string }> {
  try {
    const envelope = JSON.parse(await readBoundedResponse(response)) as {
      code?: unknown
      data?: { items?: unknown; next_cursor?: unknown }
    }
    if (envelope.code !== 200 || !envelope.data || typeof envelope.data !== 'object') {
      throw new Error('invalid envelope')
    }
    const items = envelope.data.items
    if (items !== null && items !== undefined && !Array.isArray(items)) throw new Error('invalid items')
    const nextCursor = typeof envelope.data.next_cursor === 'string' ? envelope.data.next_cursor.trim() : ''
    const grants: ExternalAiGrant[] = []
    for (const raw of (items ?? []) as Array<{ key_id?: unknown; name?: unknown; create_at?: unknown; can_configure_webhook?: unknown }>) {
      if (!raw || typeof raw !== 'object') continue
      if (raw.can_configure_webhook !== true) continue
      const clientName = parseClientName(raw.name)
      if (!clientName || !managedExternalAiApiKeyNames.has(clientName)) continue
      if (typeof raw.key_id !== 'string' || !apiKeyIdPattern.test(raw.key_id)) continue
      if (ownedKeyIds !== undefined && !ownedKeyIds.has(raw.key_id)) continue
      if (typeof raw.create_at !== 'number' || !Number.isFinite(raw.create_at) || raw.create_at <= 0) continue
      grants.push({
        id: `apikey:${raw.key_id}`,
        platform: 'unknown',
        approvedAt: new Date(raw.create_at).toISOString(),
        clientName,
        credentialKind: 'api-key',
      })
    }
    return { grants, nextCursor }
  } catch {
    throw new ArkmePluginError('external-ai-contract', '开放平台密钥列表响应无效', true, 502)
  }
}

export async function parseExternalAiApiKeyGrants(response: Response): Promise<ExternalAiGrant[]> {
  return (await parseExternalAiApiKeyGrantsPage(response)).grants
}

export async function parseExternalAiGrantPage(response: Response, manageUrl: string): Promise<ExternalAiGrantPage> {
  try {
    const { items, next } = JSON.parse(await readBoundedResponse(response)) as { items: unknown; next: unknown }
    if (items !== null && !Array.isArray(items) || Array.isArray(items) && items.length > 50
      || typeof next !== 'string' || (next !== '' && !grantId.test(next))) throw new Error('invalid page')
    const grants = (items ?? []).map((item: { id: unknown; approved_at: unknown; platform: unknown; client_name?: unknown }): ExternalAiGrant => {
      if (typeof item.id !== 'string' || !grantId.test(item.id)
        || typeof item.approved_at !== 'string' || !Number.isFinite(Date.parse(item.approved_at))) throw new Error('invalid grant')
      const platform = item.platform === 'workbuddy' || item.platform === 'doubao' || item.platform === 'claude'
        ? item.platform : 'unknown'
      const clientName = parseClientName(item.client_name)
      return { id: item.id, approvedAt: item.approved_at, platform, ...(clientName ? { clientName } : {}) }
    })
    return { grants, ...(next ? { next } : {}), manageUrl }
  } catch {
    throw new ArkmePluginError('external-ai-contract', '外部 AI 授权响应无效', true, 502)
  }
}
