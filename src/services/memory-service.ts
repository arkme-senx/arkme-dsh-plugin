import type { ArkmeSessionCredentials } from '../keychain-store.js'
import { ArkmePluginError, ServiceRuntime, objectValue, stringValue } from './service.js'

const MEMORY_SEARCH_MAX_QUERY_CHARS = 500
const MEMORY_SEARCH_DEFAULT_TOP_K = 8
const MEMORY_SEARCH_MAX_TOP_K = 8
const MEMORY_WRITE_MAX_FACTS = 5
const MEMORY_WRITE_MAX_FACT_CHARS = 200
const MEMORY_SUMMARY_LIST_LIMIT = 12
const MEMORY_SUMMARY_MAX_FACTS = 8
const MEMORY_EVIDENCE_ANCHOR_MIN_MS = 946_684_800_000 // 2000-01-01T00:00:00Z
const MEMORY_ANCHOR_TZ_OFFSET_MS = 8 * 3600_000 // Asia/Shanghai (UTC+8)

function formatEvidenceDateAnchor(latestEvidenceAt: number, firstEvidenceAt: number): string {
  const anchor = latestEvidenceAt > 0 ? latestEvidenceAt : firstEvidenceAt
  if (!Number.isFinite(anchor) || anchor < MEMORY_EVIDENCE_ANCHOR_MIN_MS) return ''
  const date = new Date(anchor + MEMORY_ANCHOR_TZ_OFFSET_MS)
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  return `[${year}-${month}]`
}

export type ArkmeMemoryLayer = 'long_term' | 'life_phase'

export interface ArkmeMemoryWriteFactsResult {
  created: number
  updated: number
  items: ArkmeMemorySearchItem[]
}

export interface ArkmeMemoryMutateResult {
  memoryId: string
  status: string
}

export interface ArkmeMemorySearchItem {
  memoryId: string
  layer: string
  fact: string
  confidence: number
  snapshotTs: number
  firstEvidenceAt?: number
  latestEvidenceAt?: number
  sourceType?: string
  scope?: string
  score?: number
  scoreReason?: string
}

export interface ArkmeMemoryDocView {
  path: string
  title: string
  nodeType: string
  detailTier: string
  sensitivity: string
  version: string
  content: string
  truncated?: boolean
}

export interface ArkmeMemorySearchResult {
  items: ArkmeMemorySearchItem[]
  searchMode: string
  doc?: ArkmeMemoryDocView
}

export interface ArkmeMemorySummarySnapshot {
  facts: string[]
  profileOverview?: string
  l0Content?: string
  l0Version?: string
}

export interface ArkmeMemoryContextTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface ArkmeMemoryContextL1Item {
  memoryId: string
  path: string
  detailTier: string
  subjectKey?: string
  subjectDisplayName?: string
  domain?: string
  inferred: boolean
  latestEvidenceAt?: number
  dateLabel?: string
  content: string
  score: number
  tokens: number
}

export interface ArkmeMemoryContextResult {
  l0Version?: string
  l0Content?: string
  l1Header?: string
  l1Items: ArkmeMemoryContextL1Item[]
  degraded: boolean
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
  const firstEvidenceAt = numberValue(item.first_evidence_at)
  const latestEvidenceAt = numberValue(item.latest_evidence_at)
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
    ...(firstEvidenceAt > 0 ? { firstEvidenceAt } : {}),
    ...(latestEvidenceAt > 0 ? { latestEvidenceAt } : {}),
    ...(sourceType === undefined ? {} : { sourceType }),
    ...(scope === undefined ? {} : { scope }),
    ...(score === undefined ? {} : { score }),
    ...(scoreReason === undefined ? {} : { scoreReason }),
  }
}

function docViewFromData(raw: unknown): ArkmeMemoryDocView | undefined {
  const doc = objectValue(raw)
  const path = stringValue(doc.path).trim()
  const content = stringValue(doc.content).trim()
  if (path === '' || content === '') return undefined
  return {
    path,
    title: stringValue(doc.title).trim(),
    nodeType: stringValue(doc.node_type).trim(),
    detailTier: stringValue(doc.detail_tier).trim(),
    sensitivity: stringValue(doc.sensitivity).trim(),
    version: stringValue(doc.version).trim(),
    content,
    ...(doc.truncated === true ? { truncated: true } : {}),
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
    const direct = cleanFactText(section.summary ?? section.preview ?? section.headline)
    if (direct !== '') {
      highlights.push(direct)
      if (highlights.length >= 4) break
      continue
    }
    const previewItems = listValue(section.preview_items)
    for (const rawItem of previewItems) {
      const item = objectValue(rawItem)
      const state = stringValue(item.state).trim().toLowerCase()
      if (state === 'deleted' || state === 'retracted' || state === 'pending_confirm') continue
      const value = cleanFactText(item.value)
      if (value === '') continue
      const label = cleanFactText(item.predicate_label)
      highlights.push(label !== '' && label !== '长期记忆' ? `${label}：${value}` : value)
      if (highlights.length >= 4) break
    }
    if (highlights.length >= 4) break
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
      scene: 'direct_self',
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
    const doc = docViewFromData(data.doc)
    return {
      items,
      searchMode: stringValue(data.search_mode).trim() || 'hybrid',
      ...(doc === undefined ? {} : { doc }),
    }
  }

  async memoryWriteFacts(
    rawFacts: readonly string[],
    options: {
      layer?: ArkmeMemoryLayer
      sourceEventId?: string
      signal?: AbortSignal
    } = {},
  ): Promise<ArkmeMemoryWriteFactsResult> {
    if (!Array.isArray(rawFacts) || rawFacts.length === 0 || rawFacts.length > MEMORY_WRITE_MAX_FACTS) {
      throw new ArkmePluginError('memory-write-invalid', '请提供 1 到 5 条有效长期记忆事实', false, 400)
    }
    const layer = (options.layer ?? 'long_term').trim()
    if (layer !== 'long_term' && layer !== 'life_phase') {
      throw new ArkmePluginError('memory-write-invalid', 'layer 仅支持 long_term 或 life_phase', false, 400)
    }
    const seen = new Set<string>()
    const facts: string[] = []
    for (const raw of rawFacts) {
      if (typeof raw !== 'string') {
        throw new ArkmePluginError('memory-write-invalid', '长期记忆事实必须是字符串', false, 400)
      }
      const cleaned = cleanFactText(raw)
      if (cleaned === '' || [...cleaned].length > MEMORY_WRITE_MAX_FACT_CHARS) {
        throw new ArkmePluginError('memory-write-invalid', '每条长期记忆事实不能为空且不超过 200 字', false, 400)
      }
      const key = cleaned.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      facts.push(cleaned)
    }
    if (facts.length === 0) {
      throw new ArkmePluginError('memory-write-invalid', '请提供至少 1 条有效长期记忆事实', false, 400)
    }

    const session = await this.runtime.requireSession()
    const baseEventId = options.sourceEventId?.trim() ?? ''
    const snapshotTs = Date.now()
    const payload = {
      scope: 'user',
      layer,
      facts: facts.map((fact, index) => ({
        fact,
        confidence: 0.85,
        snapshot_ts: snapshotTs,
        from_self: true,
        ...(baseEventId === ''
          ? {}
          : { source_event_id: facts.length > 1 ? `${baseEventId}:${index + 1}` : baseEventId }),
      })),
    }
    const data = await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
      '/api/v1/memory/write-facts',
      payload,
      session,
      options.signal,
      true,
    )
    const items = listValue(data.items)
      .map(searchItemFromData)
      .filter((item): item is ArkmeMemorySearchItem => item !== undefined)
    return {
      created: numberValue(data.created),
      updated: numberValue(data.updated),
      items,
    }
  }

  async memoryDelete(memoryId: string, signal?: AbortSignal): Promise<ArkmeMemoryMutateResult> {
    const normalizedId = memoryId.trim()
    if (normalizedId === '' || [...normalizedId].length > 128) {
      throw new ArkmePluginError('memory-forget-invalid', '请提供有效的 memory_id', false, 400)
    }
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
      '/api/v1/memory/delete',
      { memory_id: normalizedId },
      session,
      signal,
      true,
    )
    return {
      memoryId: stringValue(data.memory_id).trim() || normalizedId,
      status: stringValue(data.status).trim() || 'deleted',
    }
  }

  async memoryCorrect(memoryId: string, reason: string, signal?: AbortSignal): Promise<ArkmeMemoryMutateResult> {
    const normalizedId = memoryId.trim()
    if (normalizedId === '' || [...normalizedId].length > 128) {
      throw new ArkmePluginError('memory-forget-invalid', '请提供有效的 memory_id', false, 400)
    }
    const normalizedReason = cleanFactText(reason)
    if (normalizedReason === '' || [...normalizedReason].length > 200) {
      throw new ArkmePluginError('memory-forget-invalid', '标记纠正时请提供 1 到 200 字的 reason', false, 400)
    }
    const session = await this.runtime.requireSession()
    const data = await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
      '/api/v1/memory/correct',
      { memory_id: normalizedId, reason: normalizedReason },
      session,
      signal,
      true,
    )
    return {
      memoryId: stringValue(data.memory_id).trim() || normalizedId,
      status: stringValue(data.status).trim() || 'corrected',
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
    try {
      const l0 = await this.readContextL0(session, signal)
      if (l0 !== undefined) {
        return l0
      }
    } catch {
      // Fallback to legacy /memory/list + V3 home when memory-core does not serve /memory/context yet.
    }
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

  /**
   * Wave 3 R2-3: Per-turn dynamic L1 memory context recall via C1 /api/v1/memory/context.
   */
  async memoryContext(options: {
    sessionId?: string
    purpose?: 'chat' | 'coding'
    currentMessage: string
    recentTurns?: readonly ArkmeMemoryContextTurn[]
    l1MaxTokens?: number
    signal?: AbortSignal
  }): Promise<ArkmeMemoryContextResult> {
    const currentMessage = cleanFactText(options.currentMessage)
    if (currentMessage === '') {
      return { l1Items: [], degraded: false }
    }
    const session = await this.runtime.requireSession()
    const recentTurns = (options.recentTurns ?? [])
      .map(turn => ({
        role: turn.role,
        content: cleanFactText(turn.content).slice(0, 240),
      }))
      .filter(turn => turn.content !== '')
      .slice(-4)
    const payload: Record<string, unknown> = {
      scene: 'direct_self',
      purpose: options.purpose ?? 'coding',
      source_app: 'arko_desktop',
      current_message: currentMessage.slice(0, 500),
      ...(options.sessionId ? { session_id: options.sessionId } : {}),
      ...(recentTurns.length > 0 ? { recent_turns: recentTurns } : {}),
      token_budget: { l1_max_tokens: options.l1MaxTokens ?? 450 },
    }
    const data = await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
      '/api/v1/memory/context',
      payload,
      session,
      options.signal,
      false,
    )
    const l0 = objectValue(data.l0)
    const l0Content = stringValue(l0.content).trim()
    const l0Version = optionalString(l0.version)
    const l1Header = optionalString(data.l1_header)
    const l1Items: ArkmeMemoryContextL1Item[] = []
    for (const raw of listValue(data.l1_items)) {
      const item = objectValue(raw)
      const content = cleanFactText(item.content)
      if (content === '') continue
      const subjectKey = optionalString(item.subject_key)
      const subjectDisplayName = optionalString(item.subject_display_name)
      const domain = optionalString(item.domain)
      const dateLabel = optionalString(item.date_label)
      const latestEvidenceAt = numberValue(item.latest_evidence_at)
      l1Items.push({
        memoryId: stringValue(item.memory_id).trim(),
        path: stringValue(item.path).trim(),
        detailTier: stringValue(item.detail_tier).trim() || 'overview',
        ...(subjectKey === undefined ? {} : { subjectKey }),
        ...(subjectDisplayName === undefined ? {} : { subjectDisplayName }),
        ...(domain === undefined ? {} : { domain }),
        inferred: item.inferred === true,
        ...(latestEvidenceAt > 0 ? { latestEvidenceAt } : {}),
        ...(dateLabel === undefined ? {} : { dateLabel }),
        content,
        score: numberValue(item.score),
        tokens: numberValue(item.tokens),
      })
    }
    return {
      ...(l0Version === undefined ? {} : { l0Version }),
      ...(l0Content === '' ? {} : { l0Content }),
      ...(l1Header === undefined ? {} : { l1Header }),
      l1Items,
      degraded: data.degraded === true,
    }
  }

  private async readContextL0(
    session: ArkmeSessionCredentials,
    signal?: AbortSignal,
  ): Promise<ArkmeMemorySummarySnapshot | undefined> {
    const data = await this.runtime.authenticatedMemoryCorePost<Record<string, unknown>>(
      '/api/v1/memory/context',
      { scene: 'direct_self', purpose: 'coding' },
      session,
      signal,
      false,
    )
    const l0 = objectValue(data.l0)
    const content = stringValue(l0.content).trim()
    if (content === '') return undefined
    const version = optionalString(l0.version)
    return {
      facts: [],
      l0Content: content,
      ...(version === undefined ? {} : { l0Version: version }),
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
    const nowMs = Date.now()
    const rows = listValue(data.items)
      .map(raw => objectValue(raw))
      .filter(item => {
        // memory-core now returns each fact's status: only active facts go into the prompt
        // (pending_confirm waits for the user; superseded / expired / corrected / deleted are out).
        // An empty status means an older server that only listed live facts.
        const status = stringValue(item.status).trim().toLowerCase()
        if (status !== '' && status !== 'active') return false
        // Sensitive facts (health, finances …) stay out of the always-on summary.
        if (stringValue(item.sensitivity).trim().toLowerCase() === 'sensitive') return false
        // Expired facts must not enter the prompt even before background status transition runs.
        const validUntil = numberValue(item.valid_until)
        if (validUntil > 0 && validUntil <= nowMs) return false
        // Only facts about the user themself; facts about other people belong to search, not the summary.
        if (item.from_self === false) return false
        return cleanFactText(item.fact) !== ''
      })
      .sort((a, b) => {
        const confDiff = numberValue(b.confidence) - numberValue(a.confidence)
        if (Math.abs(confDiff) > 0.001) return confDiff
        const timeA = Math.max(numberValue(a.latest_evidence_at), numberValue(a.last_seen_at), numberValue(a.snapshot_ts))
        const timeB = Math.max(numberValue(b.latest_evidence_at), numberValue(b.last_seen_at), numberValue(b.snapshot_ts))
        return timeB - timeA
      })

    const seen = new Set<string>()
    const facts: string[] = []
    for (const row of rows) {
      const fact = cleanFactText(row.fact)
      const dedupeKey = fact.toLowerCase()
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      const anchor = formatEvidenceDateAnchor(
        numberValue(row.latest_evidence_at),
        numberValue(row.first_evidence_at),
      )
      facts.push(anchor === '' ? fact : `${anchor} ${fact}`)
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
