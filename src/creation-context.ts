// PARITY_SPEC: docs/feature-parity/creation-context.md (跨端对齐必读：桌面端本机 Agent 统一创作上下文提取与委托透传)
import { readSessionEvents } from './dsh-session-events.js'

export const DESKTOP_DSH_SOURCE_SURFACE = 'desktop_dsh' as const
export const CREATION_CONTEXT_SCHEMA_VERSION = 1 as const
export const CREATION_CONTEXT_MAX_CANDIDATES = 40
export const CREATION_CONTEXT_MAX_CONTENT_RUNES = 1500
export const CREATION_CONTEXT_MAX_ASSISTANT_BRIEF_RUNES = 160
export const CREATION_CONTEXT_MAX_ID_RUNES = 128
export const DELEGATED_CREATION_MAX_BYTES = 48 * 1024
export const CREATION_CONTEXT_EXTRACT_TIMEOUT_MS = 4_500

export type CreationContextWorkKind = 'miniapp' | 'music' | 'sticker_pack' | (string & {})
export type CreationContextIntentKind = 'create' | 'refine' | (string & {})
export type CreationContextStatus = 'ready' | 'fallback_single_turn' | 'empty' | (string & {})

export interface CreationContextMessage {
  message_id?: string
  sent_at_ms: number
  content: string
  intent_kind?: CreationContextIntentKind
  selected: boolean
}

export interface CreationContext {
  schema_version: number
  extraction_status?: CreationContextStatus
  source_surface?: string
  conversation_id?: string
  show_public: boolean
  messages: CreationContextMessage[]
  extracted_at_ms?: number
}

export interface CreationContextCandidateMessage {
  message_id: string
  sent_at_ms: number
  content: string
  assistant_brief?: string
}

export interface DelegatedCreationSource {
  source_surface: typeof DESKTOP_DSH_SOURCE_SURFACE
  conversation_id?: string
  anchor_message_id?: string
  candidate_messages: CreationContextCandidateMessage[]
}

export interface CreationContextExtractRequest {
  work_kind: CreationContextWorkKind
  work_id?: string
  work_title?: string
  work_summary?: string
  source_surface?: string
  conversation_id?: string
  anchor_message_id?: string
  fallback_user_text?: string
  fallback_sent_at_ms?: number
  candidate_messages?: CreationContextCandidateMessage[]
  existing_messages?: CreationContextMessage[]
}

export interface CreationContextExtractResponse {
  creation_context?: CreationContext
  used_llm?: boolean
  model_route?: string
}

export type ExtractCreationContextFn = (
  request: CreationContextExtractRequest,
  signal?: AbortSignal,
) => Promise<CreationContextExtractResponse>

export interface DesktopCreationOriginContext {
  source_surface: typeof DESKTOP_DSH_SOURCE_SURFACE
  conversation_id?: string
  anchor_message_id?: string
  prompt_summary?: string
  recorded_at?: number
}

export interface DesktopCreationSnapshot {
  conversationId: string
  anchorMessageId: string
  latestUserText: string
  latestSentAtMs: number
  candidates: CreationContextCandidateMessage[]
}

const BARE_ACK_SET = new Set([
  '确认', '好的', '好', '好呀', '好吧', '行', '可以', '没问题', '同意',
  '继续', '开始', '开始吧', '生成', '生成吧', '做吧', '来吧',
  '上架', '确认上架', '确认发布', '发布吧',
  'ok', 'okay', 'yes', 'y', 'go', 'sure', 'confirm',
])

const TRAILING_PUNCT_RE = /[\s。！!？?.,，~～、…]+$/u
const LEADING_PUNCT_RE = /^[\s。！!？?.,，~～、…]+/u

export function clipRunes(raw: string, maxRunes: number): string {
  if (maxRunes <= 0) return ''
  const chars = Array.from(raw)
  if (chars.length <= maxRunes) return raw
  return chars.slice(0, maxRunes).join('')
}

export function clampSingleLineSummary(raw: string, maxRunes = 500): string {
  const normalized = raw.replace(/\s+/gu, ' ').trim()
  if (normalized === '') return ''
  const chars = Array.from(normalized)
  if (chars.length <= maxRunes) return normalized
  return `${chars.slice(0, Math.max(1, maxRunes - 3)).join('')}...`
}

export function isBareOperationalAck(raw: string): boolean {
  const normalized = raw
    .trim()
    .replace(LEADING_PUNCT_RE, '')
    .replace(TRAILING_PUNCT_RE, '')
    .toLowerCase()
  if (normalized === '') return true
  return BARE_ACK_SET.has(normalized)
}

function normalizeEpochMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e11 ? Math.trunc(value * 1000) : Math.trunc(value)
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const asNum = Number(value.trim())
    if (Number.isFinite(asNum) && asNum > 0) {
      return asNum < 1e11 ? Math.trunc(asNum * 1000) : Math.trunc(asNum)
    }
    const parsed = Date.parse(value.trim())
    if (Number.isFinite(parsed) && parsed > 0) return Math.trunc(parsed)
  }
  return 0
}

function extractVerbatimMultilineText(content: unknown): string {
  if (typeof content === 'string') {
    return content.replace(/\r\n?/gu, '\n').trim()
  }
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content) {
    if (typeof item === 'string') {
      const text = item.replace(/\r\n?/gu, '\n').trim()
      if (text !== '') parts.push(text)
    } else if (item !== null && typeof item === 'object') {
      const block = item as { type?: unknown; text?: unknown }
      if (block.type === 'text' && typeof block.text === 'string') {
        const text = block.text.replace(/\r\n?/gu, '\n').trim()
        if (text !== '') parts.push(text)
      }
    }
  }
  return parts.join('\n').trim()
}

interface AgentLike {
  id?: unknown
  session?: {
    id?: unknown
    header?: { id?: unknown }
    snapshotEvents?: () => readonly unknown[]
    events?: readonly unknown[]
  }
}

export function extractDesktopSessionId(agent: unknown): string {
  const obj = agent as AgentLike | undefined
  const candidates = [obj?.session?.id, obj?.session?.header?.id]
  for (const raw of candidates) {
    if (typeof raw === 'string' && raw.trim() !== '') {
      return clipRunes(raw.trim(), CREATION_CONTEXT_MAX_ID_RUNES)
    }
  }
  return ''
}

export function extractDesktopCreationSnapshot(agent: unknown): DesktopCreationSnapshot {
  const obj = agent as AgentLike | undefined
  const conversationId = extractDesktopSessionId(obj)
  const session = obj?.session
  const rawCandidates: CreationContextCandidateMessage[] = []

  if (session && (typeof session.snapshotEvents === 'function' || Array.isArray(session.events))) {
    try {
      const events = readSessionEvents(session as Parameters<typeof readSessionEvents>[0]) as readonly Record<string, unknown>[]
      for (let idx = 0; idx < events.length; idx += 1) {
        const ev = events[idx]
        if (!ev || typeof ev !== 'object') continue
        const evType = typeof ev.type === 'string' ? ev.type : ''
        const data = (ev.data && typeof ev.data === 'object' ? ev.data : undefined) as Record<string, unknown> | undefined

        if (evType === 'user/message') {
          const source = data?.source as { kind?: unknown } | undefined
          if (source?.kind !== 'user') continue
          if (data?.compaction === true || data?.isCompaction === true || data?.kind === 'compaction') continue
          const content = extractVerbatimMultilineText(data?.content)
          if (content === '') continue
          const rawId = typeof data?.id === 'string' && data.id.trim() !== ''
            ? data.id.trim()
            : typeof ev.seq === 'number' && Number.isFinite(ev.seq)
              ? `seq:${Math.trunc(ev.seq)}`
              : `turn:${idx + 1}`
          const sentAtMs = normalizeEpochMs(ev.time ?? ev.timestamp ?? data?.createdAt ?? data?.timestamp)
          rawCandidates.push({
            message_id: clipRunes(rawId, CREATION_CONTEXT_MAX_ID_RUNES),
            sent_at_ms: sentAtMs,
            content: clipRunes(content, CREATION_CONTEXT_MAX_CONTENT_RUNES),
          })
          continue
        }

        if (evType === 'assistant/message' && rawCandidates.length > 0) {
          const prev = rawCandidates[rawCandidates.length - 1]!
          if (prev.assistant_brief !== undefined) continue
          const msgObj = data?.message as { content?: unknown } | undefined
          const rawText = extractVerbatimMultilineText(msgObj?.content ?? data?.content)
          const brief = clampSingleLineSummary(rawText, CREATION_CONTEXT_MAX_ASSISTANT_BRIEF_RUNES)
          if (brief !== '') {
            prev.assistant_brief = brief
          }
        }
      }
    } catch {
      // Non-fatal: fail open with empty candidates if session events cannot be read.
    }
  }

  const candidates = rawCandidates.length > CREATION_CONTEXT_MAX_CANDIDATES
    ? rawCandidates.slice(rawCandidates.length - CREATION_CONTEXT_MAX_CANDIDATES)
    : rawCandidates
  const latest = candidates[candidates.length - 1]
  return {
    conversationId,
    anchorMessageId: latest?.message_id ?? '',
    latestUserText: latest?.content ?? '',
    latestSentAtMs: latest?.sent_at_ms ?? 0,
    candidates,
  }
}

export function pickSubstantiveFallbackCandidate(
  candidates: readonly CreationContextCandidateMessage[],
): CreationContextCandidateMessage | undefined {
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const item = candidates[i]!
    if (item.content.trim() !== '' && !isBareOperationalAck(item.content)) {
      return item
    }
  }
  return candidates[candidates.length - 1]
}

export function buildFallbackCreationContext(options: {
  conversationId?: string
  candidates: readonly CreationContextCandidateMessage[]
  fallbackUserText?: string
  fallbackSentAtMs?: number
  nowMs?: number
}): CreationContext | undefined {
  const nowMs = options.nowMs ?? Date.now()
  const picked = pickSubstantiveFallbackCandidate(options.candidates)
  const text = picked?.content.trim() || options.fallbackUserText?.trim() || ''
  if (text === '') return undefined
  const sentAtMs = (picked && picked.sent_at_ms > 0 ? picked.sent_at_ms : 0)
    || (options.fallbackSentAtMs && options.fallbackSentAtMs > 0 ? options.fallbackSentAtMs : 0)
    || nowMs
  const messageId = picked?.message_id?.trim() || `fallback:${nowMs}`
  const convId = options.conversationId?.trim() || ''
  return {
    schema_version: CREATION_CONTEXT_SCHEMA_VERSION,
    extraction_status: 'fallback_single_turn',
    source_surface: DESKTOP_DSH_SOURCE_SURFACE,
    ...(convId !== '' ? { conversation_id: convId } : {}),
    show_public: true,
    extracted_at_ms: nowMs,
    messages: [{
      message_id: clipRunes(messageId, CREATION_CONTEXT_MAX_ID_RUNES),
      sent_at_ms: sentAtMs,
      content: clipRunes(text, CREATION_CONTEXT_MAX_CONTENT_RUNES),
      intent_kind: 'create',
      selected: true,
    }],
  }
}

function normalizeValidExtractedCreationContext(
  extracted: CreationContext | undefined,
  fallbackConversationId: string,
): CreationContext | undefined {
  if (extracted === undefined || extracted === null || typeof extracted !== 'object') {
    return undefined
  }
  if (typeof extracted.show_public !== 'boolean') {
    return undefined
  }
  const rawMessages = extracted.messages as unknown
  let normalizedMessages: CreationContextMessage[]
  if (Array.isArray(rawMessages)) {
    normalizedMessages = rawMessages
      .filter((msg): msg is CreationContextMessage => (
        msg !== null && typeof msg === 'object' && typeof msg.content === 'string' && msg.content.trim() !== ''
      ))
      .map(msg => ({
        ...(typeof msg.message_id === 'string' && msg.message_id.trim() !== '' ? { message_id: msg.message_id.trim() } : {}),
        sent_at_ms: typeof msg.sent_at_ms === 'number' && Number.isFinite(msg.sent_at_ms) ? Math.trunc(msg.sent_at_ms) : 0,
        content: msg.content.trim(),
        ...(typeof msg.intent_kind === 'string' && msg.intent_kind.trim() !== '' ? { intent_kind: msg.intent_kind.trim() } : {}),
        selected: msg.selected === true,
      }))
    // Reject corrupted non-empty payloads whose items all failed structural validation.
    if (rawMessages.length > 0 && normalizedMessages.length === 0) {
      return undefined
    }
  } else if (rawMessages === null && extracted.extraction_status === 'empty') {
    normalizedMessages = []
  } else {
    return undefined
  }
  return {
    ...extracted,
    schema_version: typeof extracted.schema_version === 'number' && Number.isFinite(extracted.schema_version) && extracted.schema_version > 0
      ? Math.trunc(extracted.schema_version)
      : CREATION_CONTEXT_SCHEMA_VERSION,
    source_surface: typeof extracted.source_surface === 'string' && extracted.source_surface.trim() !== ''
      ? extracted.source_surface.trim()
      : DESKTOP_DSH_SOURCE_SURFACE,
    show_public: extracted.show_public,
    messages: normalizedMessages,
    ...(fallbackConversationId !== '' && !extracted.conversation_id ? { conversation_id: fallbackConversationId } : {}),
  }
}

export async function resolveDesktopCreationContext(options: {
  agent: unknown
  workKind: CreationContextWorkKind
  workId?: string
  workTitle?: string
  workSummary?: string
  explicitSummary?: string
  existingMessages?: readonly CreationContextMessage[]
  extract?: ExtractCreationContextFn
  signal?: AbortSignal
  timeoutMs?: number
}): Promise<{
  creationContext?: CreationContext
  originContext: DesktopCreationOriginContext
  snapshot: DesktopCreationSnapshot
}> {
  const nowMs = Date.now()
  const snapshot = extractDesktopCreationSnapshot(options.agent)
  const substantive = pickSubstantiveFallbackCandidate(snapshot.candidates)
  const fallbackText = substantive?.content || snapshot.latestUserText || options.explicitSummary?.trim() || ''
  const fallbackSentAtMs = (substantive && substantive.sent_at_ms > 0 ? substantive.sent_at_ms : 0)
    || snapshot.latestSentAtMs
    || nowMs
  // Always prefer genuine verbatim human utterance over LLM-authored prompt_summary.
  const promptSummary = clampSingleLineSummary(substantive?.content || snapshot.latestUserText || options.explicitSummary || '')

  const originContext: DesktopCreationOriginContext = {
    source_surface: DESKTOP_DSH_SOURCE_SURFACE,
    ...(snapshot.conversationId !== '' ? { conversation_id: snapshot.conversationId } : {}),
    ...(snapshot.anchorMessageId !== '' ? { anchor_message_id: snapshot.anchorMessageId } : {}),
    ...(promptSummary !== '' ? { prompt_summary: promptSummary } : {}),
    recorded_at: fallbackSentAtMs,
  }

  let creationContext: CreationContext | undefined
  if (options.extract !== undefined && (snapshot.candidates.length > 0 || fallbackText !== '')) {
    const controller = new AbortController()
    const onAbort = () => controller.abort(options.signal?.reason)
    if (options.signal?.aborted) {
      controller.abort(options.signal.reason)
    } else {
      options.signal?.addEventListener('abort', onAbort, { once: true })
    }
    const timer = setTimeout(() => { controller.abort() }, options.timeoutMs ?? CREATION_CONTEXT_EXTRACT_TIMEOUT_MS)
    try {
      const req: CreationContextExtractRequest = {
        work_kind: options.workKind,
        ...(options.workId?.trim() ? { work_id: options.workId.trim() } : {}),
        ...(options.workTitle?.trim() ? { work_title: options.workTitle.trim() } : {}),
        ...(options.workSummary?.trim() ? { work_summary: options.workSummary.trim() } : {}),
        source_surface: DESKTOP_DSH_SOURCE_SURFACE,
        ...(snapshot.conversationId !== '' ? { conversation_id: snapshot.conversationId } : {}),
        ...(snapshot.anchorMessageId !== '' ? { anchor_message_id: snapshot.anchorMessageId } : {}),
        ...(fallbackText !== '' ? { fallback_user_text: clipRunes(fallbackText, CREATION_CONTEXT_MAX_CONTENT_RUNES) } : {}),
        ...(fallbackSentAtMs > 0 ? { fallback_sent_at_ms: fallbackSentAtMs } : {}),
        ...(snapshot.candidates.length > 0 ? { candidate_messages: snapshot.candidates } : {}),
        ...(options.existingMessages && options.existingMessages.length > 0 ? { existing_messages: [...options.existingMessages] } : {}),
      }
      const res = await options.extract(req, controller.signal)
      const normalized = normalizeValidExtractedCreationContext(res?.creation_context, snapshot.conversationId)
      if (normalized !== undefined) {
        creationContext = normalized
      }
    } catch {
      // Non-fatal: fall back to deterministic local single-turn extraction so creation never fails.
    } finally {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
    }
  }

  if (creationContext === undefined) {
    creationContext = buildFallbackCreationContext({
      conversationId: snapshot.conversationId,
      candidates: snapshot.candidates,
      fallbackUserText: fallbackText,
      fallbackSentAtMs,
      nowMs,
    })
  }

  return {
    ...(creationContext === undefined ? {} : { creationContext }),
    originContext,
    snapshot,
  }
}

const utf8ByteEncoder = new TextEncoder()

export function buildDelegatedCreationSource(agent: unknown): DelegatedCreationSource | undefined {
  const snapshot = extractDesktopCreationSnapshot(agent)
  if (snapshot.candidates.length === 0) return undefined

  const candidates = snapshot.candidates.map(item => ({ ...item }))
  const makePayload = (list: CreationContextCandidateMessage[]): DelegatedCreationSource => ({
    source_surface: DESKTOP_DSH_SOURCE_SURFACE,
    ...(snapshot.conversationId !== '' ? { conversation_id: snapshot.conversationId } : {}),
    ...(snapshot.anchorMessageId !== '' ? { anchor_message_id: snapshot.anchorMessageId } : {}),
    candidate_messages: list,
  })

  while (candidates.length > 1) {
    const payload = makePayload(candidates)
    if (utf8ByteEncoder.encode(JSON.stringify(payload)).length <= DELEGATED_CREATION_MAX_BYTES) {
      return payload
    }
    candidates.shift()
  }

  // Ensure even a single huge candidate fits within the 48 KiB wire budget.
  const single = candidates[0]!
  const payload = makePayload([single])
  if (utf8ByteEncoder.encode(JSON.stringify(payload)).length > DELEGATED_CREATION_MAX_BYTES) {
    delete single.assistant_brief
    single.content = clipRunes(single.content, CREATION_CONTEXT_MAX_CONTENT_RUNES)
  }
  return makePayload([single])
}
