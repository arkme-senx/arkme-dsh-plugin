import type { ArkmeSessionCredentials } from '../keychain-store.js'
import { ArkmePluginError, ServiceRuntime, objectValue, stringValue } from './service.js'

const MEMORY_SEARCH_MAX_QUERY_CHARS = 500
const MEMORY_SEARCH_DEFAULT_TOP_K = 8
const MEMORY_SEARCH_MAX_TOP_K = 8
const MEMORY_SUMMARY_LIST_LIMIT = 12
const MEMORY_SUMMARY_MAX_FACTS = 8

export interface ArkmeMemorySearchItem {
  memoryId: string
  layer: string
  fact: string
  confidence: number
  snapshotTs: number
  sourceType?: string
  scope?: string
  score?: number
  scoreReason?: string
}

export interface ArkmeMemorySearchResult {
  items: ArkmeMemorySearchItem[]
  searchMode: string
}

export interface ArkmeMemorySummarySnapshot {
  facts: string[]
  profileOverview?: string
}

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function optionalString(value: unknown): string | undefined {
  const trimmed = stringValue(value).trim()
  return trimmed === '' ? undefined : trimmed
}

function listValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function cleanFactText(value: unknown): string {
  return stringValue(value)
    .replace(/[\u0000-\u001F\u007F\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function searchItemFromData(raw: unknown): ArkmeMemorySearchItem | undefined {
  const item = objectValue(raw)
  const memoryId = stringValue(item.memory_id).trim()
  const fact = cleanFactText(item.fact)
  if (memoryId === '' || fact === '') return undefined
  const layer = stringValue(item.layer).trim() || 'long_term'
  const confidence = numberValue(item.confidence)
  const snapshotTs = numberValue(item.snapshot_ts)
  const sourceType = optionalString(item.source_type)
  const scope = optionalString(item.scope)
  const score = typeof item.score === 'number' && Number.isFinite(item.score) ? item.score : undefined
  const scoreReason = optionalString(item.score_reason)
  return {
    memoryId,
    layer,
    fact,
    confidence,
    snapshotTs,
    ...(sourceType === undefined ? {} : { sourceType }),
    ...(scope === undefined ? {} : { scope }),
    ...(score === undefined ? {} : { score }),
    ...(scoreReason === undefined ? {} : { scoreReason }),
  }
}

function extractOverviewFromV3Home(raw: Record<string, unknown>): string | undefined {
  const snapshot = objectValue(raw.snapshot)
  const candidates = [
    snapshot.summary,
    snapshot.overview,
    snapshot.headline,
    raw.summary,
    raw.overview,
  ]
  for (const candidate of candidates) {
    const cleaned = cleanFactText(candidate)
    if (cleaned !== '') return cleaned
  }
  const sections = listValue(snapshot.sections ?? raw.sections)
  const highlights: string[] = []
  for (const rawSection of sections) {
    const section = objectValue(rawSection)
    const text = cleanFactText(section.summary ?? section.preview ?? section.headline)
    if (text !== '') highlights.push(text)
    if (highlights.length >= 2) break
  }
  return highlights.length > 0 ? highlights.join('；') : undefined
}

export class MemoryService {
  constructor(private readonly runtime: ServiceRuntime) {}

  async memorySearch(
    query: string,
    options: {
      topK?: number
      layer?: string
      scope?: string
      signal?: AbortSignal
    } = {},
  ): Promise<ArkmeMemorySearchResult> {
    const normalizedQuery = query.trim()
    if (normalizedQuery === '' || [...normalizedQuery].length > MEMORY_SEARCH_MAX_QUERY_CHARS) {
      throw new ArkmePluginError('memory-search-invalid', '长期记忆检索问题不能为空或超过 500 字', false, 400)
    }
    const rawTopK = options.topK ?? MEMORY_SEARCH_DEFAULT_TOP_K
    if (!Number.isSafeInteger(rawTopK) || rawTopK < 1 || rawTopK > MEMORY_SEARCH_MAX_TOP_K) {
      throw new ArkmePluginError('memory-search-invalid', 'top_k 必须在 1 到 8 之间', false, 400)
    }
    const layer = options.layer?.trim()
    const scope = options.scope?.trim()
    const session = await this.runtime.requireSession()
    const payload: Record<string, unknown> = {
      query: normalizedQuery,
      top_k: rawTopK,
      intent: 'agent_grounding',
      ...(layer ? { layer } : {}),
      ...(scope ? { scope } : {}),
    }
    const data = await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
      '/api/v1/memory/search',
      payload,
      session,
      options.signal,
      false,
    )
    const items = listValue(data.items)
      .map(searchItemFromData)
      .filter((item): item is ArkmeMemorySearchItem => item !== undefined)
      .slice(0, rawTopK)
    return {
      items,
      searchMode: stringValue(data.search_mode).trim() || 'hybrid',
    }
  }

  /**
   * Builds a compact, cache-friendly summary of the signed-in user's long-term
   * memory facts (and V3 profile overview when published) for system prompt
   * injection. Fails soft per source so missing snapshots never break startup,
   * while rethrowing when every source fails so callers keep their last known
   * summary during transient outages.
   */
  async memorySummarySnapshot(signal?: AbortSignal): Promise<ArkmeMemorySummarySnapshot> {
    const session = await this.runtime.requireSession()
    const [factsResult, overviewResult] = await Promise.allSettled([
      this.readTopDurableFacts(session, signal),
      this.readProfileV3Overview(session, signal),
    ])
    if (factsResult.status === 'rejected' && overviewResult.status === 'rejected') {
      throw factsResult.reason
    }
    const facts = factsResult.status === 'fulfilled' ? factsResult.value : []
    const profileOverview = overviewResult.status === 'fulfilled' ? overviewResult.value : undefined
    return {
      facts,
      ...(profileOverview === undefined ? {} : { profileOverview }),
    }
  }

  private async readTopDurableFacts(
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<string[]> {
    const data = await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
      '/api/v1/memory/list',
      { limit: MEMORY_SUMMARY_LIST_LIMIT },
      session,
      signal,
      false,
    )
    const rows = listValue(data.items)
      .map(raw => objectValue(raw))
      .filter(item => {
        const status = stringValue(item.status).trim().toLowerCase()
        if (status === 'deleted' || status === 'retracted') return false
        // Only inject facts attributable to the user or confirmed without third-party flag.
        if (item.from_self === false) return false
        return cleanFactText(item.fact) !== ''
      })
      .sort((a, b) => {
        const confDiff = numberValue(b.confidence) - numberValue(a.confidence)
        if (Math.abs(confDiff) > 0.001) return confDiff
        const timeA = Math.max(numberValue(a.last_seen_at), numberValue(a.snapshot_ts))
        const timeB = Math.max(numberValue(b.last_seen_at), numberValue(b.snapshot_ts))
        return timeB - timeA
      })

    const seen = new Set<string>()
    const facts: string[] = []
    for (const row of rows) {
      const fact = cleanFactText(row.fact)
      const dedupeKey = fact.toLowerCase()
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      facts.push(fact)
      if (facts.length >= MEMORY_SUMMARY_MAX_FACTS) break
    }
    return facts
  }

  private async readProfileV3Overview(
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    const data = await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
      '/api/v1/personal-profile/v3/experience/home',
      {},
      session,
      signal,
      false,
    )
    return extractOverviewFromV3Home(data)
  }
}
