import { readBoundedResponse } from './openapi-mcp/bounded-response.js'
import { ArkmePluginError } from './services/service-error.js'

export type ExternalAiPlatform = 'workbuddy' | 'doubao' | 'claude' | 'unknown'
export interface ExternalAiGrant { id: string; platform: ExternalAiPlatform; approvedAt: string }
export interface ExternalAiGrantPage { grants: ExternalAiGrant[]; next?: string; manageUrl: string }

const grantId = /^[A-Za-z0-9_-]{43}$/
export function assertExternalAiGrantId(value: string): void {
  if (!grantId.test(value)) throw new ArkmePluginError('external-ai-invalid-id', '授权标识无效', false, 400)
}

export async function parseExternalAiGrantPage(response: Response, manageUrl: string): Promise<ExternalAiGrantPage> {
  try {
    const { items, next } = JSON.parse(await readBoundedResponse(response)) as { items: unknown; next: unknown }
    if (items !== null && !Array.isArray(items) || Array.isArray(items) && items.length > 50
      || typeof next !== 'string' || (next !== '' && !grantId.test(next))) throw new Error('invalid page')
    const grants = (items ?? []).map((item: { id: unknown; approved_at: unknown; platform: unknown }): ExternalAiGrant => {
      if (typeof item.id !== 'string' || !grantId.test(item.id)
        || typeof item.approved_at !== 'string' || !Number.isFinite(Date.parse(item.approved_at))) throw new Error('invalid grant')
      const platform = item.platform === 'workbuddy' || item.platform === 'doubao' || item.platform === 'claude'
        ? item.platform : 'unknown'
      return { id: item.id, approvedAt: item.approved_at, platform }
    })
    return { grants, ...(next ? { next } : {}), manageUrl }
  } catch {
    throw new ArkmePluginError('external-ai-contract', '外部 AI 授权响应无效', true, 502)
  }
}
