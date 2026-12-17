// PARITY_SPEC: docs/feature-parity/full-data-day-review-v2.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { parseReviewPromptSnapshot, type ReviewPromptSnapshot } from './calendar-day-review-prompts.js'
/** Calendar review v1/v2: separate from recording-only summaries. Durable owner contract. */
export const DAY_REVIEW_LEGACY_SOURCES = ['chat', 'location', 'self', 'call', 'audio'] as const
export const DAY_REVIEW_SOURCES = ['chat', 'location', 'self', 'call', 'audio', 'activity'] as const
export type DayReviewSource = typeof DAY_REVIEW_SOURCES[number]
export const DAY_REVIEW_LABELS: Record<DayReviewSource, string> = {
  chat: '对话', location: '位置', self: '发给自己', call: '通话', audio: '录音转写', activity: '操作足迹',
}
export interface DayReviewQuery { accountScope: string; bucketDate: string; timezone: string }
export interface DayReviewEvidence { ref: string; kind: DayReviewSource; label: string }
export interface DayReviewDetails {
  scene: string; roles: string[]; events: string[]; mood: string; todos: string[]; quotes: string[]
  otherInfo: Array<{ label: string; value: string }>
}
export interface DayReviewCoverageDetails {
  queryStatus: 'complete' | 'partial' | 'unknown'; contentStatus: 'complete' | 'partial' | 'unknown'
  historyStatus: 'complete' | 'partial' | 'unknown'; relationStatus: 'complete' | 'partial' | 'unknown'
  visibleCount: number; textCount: number; mediaCount: number; skippedCount: number
}
export interface DayReviewPoint { text: string; sourceRefs: string[]; details?: DayReviewDetails; sectionTitle?: string }
export interface DayReviewEvent extends DayReviewPoint {
  title: string; startAtMillis: number | null; endAtMillis: number | null
  parallelActions?: string[]; importance?: 'high' | 'medium' | 'low'; selfActive?: boolean; badges?: string[]
}
export interface DayReviewCoverage {
  kind: DayReviewSource; status: 'complete' | 'partial' | 'unavailable' | 'empty'; count: number; note: string; details?: DayReviewCoverageDetails
}
export interface DayReviewResult {
  id: string; snapshotId: string; generatedAtMillis: number; modelName: string; sourceKinds: DayReviewSource[]
  coverage: DayReviewCoverage[]; summary: DayReviewPoint[]; timeline: DayReviewEvent[]; sources: DayReviewEvidence[]
  promptSnapshot?: ReviewPromptSnapshot; engineVersion?: string; summaryMarkdown?: string
}
export interface DayReviewJob {
  id: string; status: 'queued' | 'collecting' | 'organizing' | 'generating' | 'failed'; message: string; failureCode: string; resumable: boolean
}
export interface DayReviewState {
  supported: boolean; job: DayReviewJob | null; result: DayReviewResult | null; freshness: 'changed' | 'unchanged' | 'unknown'; pendingRequestId?: string; resultError?: 'source_revoked' | 'source_changed'
  versions: Array<{ id: string; generatedAtMillis: number }>
  availableSourceKinds?: DayReviewSource[]
}
export const emptyDayReviewState = (): DayReviewState => ({ supported: false, job: null, result: null, freshness: 'unknown', versions: [] })

const invalid = (): never => { throw new Error('日历回顾数据格式不完整，请稍后重试') }
export const reviewObject = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : invalid()
export const reviewText = (v: unknown, max = 512): string => typeof v === 'string' && v.trim() && (v.length <= max || [...v].length <= max) ? v : invalid()
const array = (v: unknown, max: number): unknown[] => Array.isArray(v) && v.length <= max ? v : invalid()
const number = (v: unknown): number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : invalid()
export function reviewKinds(v: unknown): DayReviewSource[] {
  const values = array(v, DAY_REVIEW_SOURCES.length)
  if (!values.length || new Set(values).size !== values.length || values.some(x => !DAY_REVIEW_SOURCES.includes(x as DayReviewSource))) invalid()
  return DAY_REVIEW_SOURCES.filter(x => values.includes(x))
}
const optionalText = (v: unknown, max: number): string => v === '' ? '' : reviewText(v, max)
function parseDetails(value: unknown): DayReviewDetails {
  const d = reviewObject(value)
  const list = (v: unknown, max = 100) => array(v, max).map(x => reviewText(x, 2000))
  return { scene: optionalText(d.scene, 200), mood: optionalText(d.mood, 1000), roles: list(d.roles), events: list(d.events),
    todos: list(d.todos), quotes: list(d.quotes, 32), otherInfo: array(d.other_info, 20).map(x => {
      const item = reviewObject(x); return { label: reviewText(item.label, 100), value: reviewText(item.value, 2000) }
    }) }
}
function parseCoverageDetails(value: unknown, kind: DayReviewSource, count: number): DayReviewCoverageDetails {
  const d = reviewObject(value)
  const status = (v: unknown): DayReviewCoverageDetails['queryStatus'] => ['complete', 'partial', 'unknown'].includes(String(v)) ? v as DayReviewCoverageDetails['queryStatus'] : invalid()
  const details = { queryStatus: status(d.query_status), contentStatus: status(d.content_status), historyStatus: status(d.history_status), relationStatus: status(d.relation_status),
    visibleCount: number(d.visible_count), textCount: number(d.text_count), mediaCount: number(d.media_count), skippedCount: number(d.skipped_count) }
  if (kind !== 'chat' || details.visibleCount !== count + details.skippedCount || details.textCount > count || details.mediaCount > count) invalid()
  return details
}
export function parseDayReviewQuery(value: unknown): DayReviewQuery {
  const v = reviewObject(value), bucketDate = reviewText(v.bucketDate, 10), timezone = reviewText(v.timezone, 100)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(bucketDate) || new Date(`${bucketDate}T00:00:00Z`).toISOString().slice(0, 10) !== bucketDate) invalid()
  new Intl.DateTimeFormat('en', { timeZone: timezone }).format()
  return { accountScope: reviewText(v.accountScope, 200), bucketDate, timezone }
}
export function assertDayReviewEnvelope(v: Record<string, unknown>, q: DayReviewQuery): void {
  if (v.schema_version !== 1 || v.scope !== 'calendar_day' || v.date !== q.bucketDate || v.time_zone !== q.timezone) invalid()
}
export function parseDayReviewResult(value: unknown, q: DayReviewQuery): DayReviewResult {
  const v = reviewObject(value)
  assertDayReviewEnvelope(v, q)
  const sourceKinds = reviewKinds(v.source_kinds)
  const sources = array(v.sources, 100000).map(x => {
    const item = reviewObject(x), kind = item.kind as DayReviewSource
    if (!sourceKinds.includes(kind)) invalid()
    return { ref: reviewText(item.ref, 4096), kind, label: reviewText(item.label, 200) }
  })
  const refs = new Set(sources.map(x => x.ref))
  if (refs.size !== sources.length) invalid()
  const point = (value: unknown): DayReviewPoint => {
    const p = reviewObject(value), sourceRefs = array(p.source_refs, 100).map(x => reviewText(x, 4096))
    if (!sourceRefs.length || new Set(sourceRefs).size !== sourceRefs.length || sourceRefs.some(x => !refs.has(x))) invalid()
    const sectionTitle = typeof p.section_title === 'string' && p.section_title.trim() ? reviewText(p.section_title, 120) : undefined
    return { text: reviewText(p.text, 10000), sourceRefs, ...(sectionTitle ? { sectionTitle } : {}), ...(p.details === undefined ? {} : { details: parseDetails(p.details) }) }
  }
  const coverage = array(v.coverage, DAY_REVIEW_SOURCES.length).map(x => {
    const item = reviewObject(x), kind = item.kind as DayReviewSource, status = item.status as DayReviewCoverage['status']
    if (!sourceKinds.includes(kind) || !['complete', 'partial', 'unavailable', 'empty'].includes(status)) invalid()
    const count = number(item.count)
    if (status === 'empty' && count !== 0) invalid()
    return { kind, status, count, note: item.note ? reviewText(item.note, 1000) : '', ...(item.details === undefined ? {} : { details: parseCoverageDetails(item.details, kind, count) }) }
  })
  if (coverage.length !== sourceKinds.length || new Set(coverage.map(x => x.kind)).size !== sourceKinds.length) invalid()
  const dateAt = (time: number) => new Intl.DateTimeFormat('en-CA', { timeZone: q.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(time)
  const timeline = array(v.timeline, 500).map(x => {
    const event = reviewObject(x), startAtMillis = event.start_at === null ? null : number(event.start_at), endAtMillis = event.end_at === null ? null : number(event.end_at)
    if ((startAtMillis === null) !== (endAtMillis === null)) invalid()
    if (startAtMillis !== null && endAtMillis !== null && (endAtMillis < startAtMillis || dateAt(startAtMillis) !== q.bucketDate || dateAt(Math.max(startAtMillis, endAtMillis - 1)) !== q.bucketDate)) invalid()
    const parallelActions = Array.isArray(event.parallel_actions) ? array(event.parallel_actions, 20).map(s => reviewText(s, 500)) : undefined
    const importance: 'high' | 'medium' | 'low' | undefined = event.importance === 'high' || event.importance === 'medium' || event.importance === 'low' ? event.importance : undefined
    const selfActive = typeof event.self_active === 'boolean' ? event.self_active : undefined
    const badges = Array.isArray(event.badges) ? array(event.badges, 16).map(s => reviewText(s, 64)) : undefined
    return {
      ...point(event), title: reviewText(event.title, 200), startAtMillis, endAtMillis,
      ...(parallelActions?.length ? { parallelActions } : {}),
      ...(importance ? { importance } : {}),
      ...(selfActive !== undefined ? { selfActive } : {}),
      ...(badges?.length ? { badges } : {}),
    }
  }).sort((a, b) => (a.startAtMillis ?? Infinity) - (b.startAtMillis ?? Infinity))
  const engineVersion = typeof v.engine_version === 'string' && v.engine_version.trim() ? reviewText(v.engine_version, 64) : undefined
  const summaryMarkdown = typeof v.summary_markdown === 'string' && v.summary_markdown.trim() ? reviewText(v.summary_markdown, 32000) : undefined
  return { id: reviewText(v.id), snapshotId: reviewText(v.snapshot_id), generatedAtMillis: number(v.generated_at),
    modelName: reviewText(v.model_name, 200), sourceKinds, coverage, sources, summary: array(v.summary, 500).map(point), timeline,
    ...(engineVersion ? { engineVersion } : {}),
    ...(summaryMarkdown ? { summaryMarkdown } : {}),
    ...(v.prompt_snapshot === undefined ? {} : { promptSnapshot: parseReviewPromptSnapshot(v.prompt_snapshot) }) }
}
export function parseDayReviewState(value: unknown, q: DayReviewQuery): DayReviewState {
  const v = reviewObject(value)
  assertDayReviewEnvelope(v, q)
  let job: DayReviewJob | null = null
  if (v.job !== null) {
    const j = reviewObject(v.job), status = j.status as DayReviewJob['status']
    if (!['queued', 'collecting', 'organizing', 'generating', 'failed'].includes(status)) invalid()
    job = { id: reviewText(j.id), status, message: j.message ? reviewText(j.message, 1000) : '', failureCode: typeof j.failure_code === 'string' ? j.failure_code : '', resumable: j.resumable === true }
  }
  const versions = array(v.versions, 30).map(x => {
    const version = reviewObject(x)
    return { id: reviewText(version.id), generatedAtMillis: number(version.generated_at) }
  })
  if (new Set(versions.map(x => x.id)).size !== versions.length) invalid()
  if (v.result_error !== undefined && !['source_revoked', 'source_changed'].includes(String(v.result_error))) invalid()
  if (v.result_error && v.result !== null) invalid()
  return { ...(v.result_error ? { resultError: v.result_error as NonNullable<DayReviewState['resultError']> } : {}), supported: true, job, result: v.result === null ? null : parseDayReviewResult(v.result, q),
    freshness: ['changed', 'unchanged', 'unknown'].includes(String(v.freshness)) ? v.freshness as DayReviewState['freshness'] : invalid(), versions }
}

export interface DayReviewCreateInput extends DayReviewQuery { requestId: string; modelCode?: string; modelRoute?: string; sourceKinds: DayReviewSource[]; promptConfig?: import('./calendar-day-review-prompts.js').ReviewPromptConfig; reuseResultId?: string }
export interface DayReviewEvidenceQuery extends DayReviewQuery { resultId: string; sourceRef: string }
export interface DayReviewOriginalEvidence { ref: string; resultId: string; kind: DayReviewSource; subtype: string; label: string; text: string; startAtMillis: number | null; endAtMillis: number | null }

export interface DayReviewModels {
  defaultCode: string; defaultRoute?: string; unified?: boolean
  models: Array<{ code: string; displayName: string; route?: string; catalogRoute?: string; origin?: 'official' | 'user-provided' }>
}
const reviewUUID = '[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const reviewUserRoute = new RegExp(`^user-api/${reviewUUID}/${reviewUUID}$`)
export const validDayReviewModelRoute = (route: string): boolean => /^managed-ai\/[a-z0-9][a-z0-9._-]{0,127}$/.test(route) || reviewUserRoute.test(route)
export function parseDayReviewModels(value: unknown, q: DayReviewQuery): DayReviewModels {
  const v = reviewObject(value); assertDayReviewEnvelope(v, q)
  const unified = v.unified_models_v1 === true
  const models = array(v.models, unified ? 288 : 20).map((raw): DayReviewModels['models'][number] => {
    const m = reviewObject(raw)
    const base = { code: reviewText(m.code, 128), displayName: reviewText(m.display_name, 200) }
    if (!unified) return base
    const route = reviewText(m.route, 256), catalogRoute = reviewText(m.catalog_route, 256)
    if (m.origin !== 'official' && m.origin !== 'user-provided') return invalid()
    if (m.origin === 'official' ? !/^managed-ai\/[a-z0-9][a-z0-9._-]{0,127}$/.test(route) || route !== `managed-ai/${base.code}` || catalogRoute !== base.code
      : !reviewUserRoute.test(route) || !route.startsWith(`${catalogRoute}/`) || catalogRoute !== base.code) return invalid()
    return { ...base, route, catalogRoute, origin: m.origin }
  })
  if (!models.length || new Set(models.map(m => m.code)).size !== models.length) invalid()
  return { defaultCode: reviewText(v.default_code, 128), models, ...(unified ? { unified: true, defaultRoute: typeof v.default_route === 'string' && v.default_route.length <= 256 ? v.default_route : invalid() } : {}) }
}

export interface DayReviewMonthQuery {
  accountScope: string
  month: string
  timezone: string
}
export interface DayReviewMonthDayStatus {
  date: string
  status: 'ready' | 'running' | 'failed'
  hasResult: boolean
  running: boolean
  latestResultId?: string
  generatedAtMillis?: number
}
export interface DayReviewMonthStatus {
  supported: boolean
  month: string
  timezone: string
  days: DayReviewMonthDayStatus[]
}
export const emptyDayReviewMonthStatus = (month: string, timezone: string): DayReviewMonthStatus => ({
  supported: false, month, timezone, days: [],
})
export function parseDayReviewMonthQuery(value: unknown): DayReviewMonthQuery {
  const v = reviewObject(value), month = reviewText(v.month, 7), timezone = reviewText(v.timezone, 100)
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) invalid()
  new Intl.DateTimeFormat('en', { timeZone: timezone }).format()
  return { accountScope: reviewText(v.accountScope, 200), month, timezone }
}
export function parseDayReviewMonthStatus(value: unknown, q: DayReviewMonthQuery): DayReviewMonthStatus {
  const v = reviewObject(value)
  if (v.schema_version !== 1 || v.scope !== 'calendar_day' || v.month !== q.month || v.time_zone !== q.timezone) invalid()
  const rawDays = array(v.days, 31)
  const seen = new Set<string>()
  const days = rawDays.map((raw): DayReviewMonthDayStatus => {
    const item = reviewObject(raw)
    const date = reviewText(item.date, 10)
    if (!date.startsWith(`${q.month}-`) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date || seen.has(date)) invalid()
    seen.add(date)
    const status = String(item.status)
    if (!['ready', 'running', 'failed'].includes(status)) invalid()
    const hasResult = item.has_result === true
    const running = item.running === true
    const latestResultId = item.latest_result_id === undefined || item.latest_result_id === '' ? undefined : reviewText(item.latest_result_id)
    const generatedAtMillis = item.generated_at === undefined || item.generated_at === 0 ? undefined : number(item.generated_at)
    return {
      date,
      status: status as DayReviewMonthDayStatus['status'],
      hasResult,
      running,
      ...(latestResultId ? { latestResultId } : {}),
      ...(generatedAtMillis !== undefined ? { generatedAtMillis } : {}),
    }
  }).sort((a, b) => a.date.localeCompare(b.date))
  return { supported: true, month: q.month, timezone: q.timezone, days }
}

export function formatDayReviewMarkdown(result: DayReviewResult, bucketDate: string, timezone: string, scope: 'mainline' | 'all' = 'mainline'): string {
  const lines: string[] = [`# ${bucketDate} 全数据日回顾`, '']
  const formatTime = (at: number | null) => at === null ? '时间未知' : new Intl.DateTimeFormat('zh-CN', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hour12: false }).format(at)
  const summaryTodos = result.summary.flatMap(point => point.details?.todos ?? [])
  if (result.summaryMarkdown?.trim()) {
    const md = result.summaryMarkdown.trim()
    lines.push(md, '')
    const missingTodos = summaryTodos.filter(todo => !md.includes(todo))
    if (missingTodos.length) {
      lines.push('### 待办事项', '')
      for (const todo of missingTodos) lines.push(`- [ ] ${todo}`)
      lines.push('')
    }
  } else if (result.summary.length) {
    lines.push('## 日总结', '')
    for (const point of result.summary) {
      if (point.sectionTitle) lines.push(`### ${point.sectionTitle}`)
      lines.push(point.text)
      if (point.details?.todos.length) {
        for (const todo of point.details.todos) lines.push(`- [ ] ${todo}`)
      }
      lines.push('')
    }
  }
  const visible = scope === 'mainline' && result.timeline.some(e => e.selfActive === false)
    ? result.timeline.filter(e => e.selfActive !== false)
    : result.timeline
  if (visible.length) {
    lines.push('## 时间轴', '')
    for (const ev of visible) {
      const range = ev.startAtMillis !== null && ev.endAtMillis !== null && ev.endAtMillis > ev.startAtMillis
        ? `${formatTime(ev.startAtMillis)}–${formatTime(ev.endAtMillis)}`
        : formatTime(ev.startAtMillis)
      lines.push(`- **${range} · ${ev.title}**`)
      lines.push(`  ${ev.text}`)
      if (ev.parallelActions?.length) {
        for (const act of ev.parallelActions) lines.push(`  - 并行动作：${act}`)
      }
      if (ev.details?.todos.length) {
        for (const todo of ev.details.todos) lines.push(`  - [ ] ${todo}`)
      }
    }
    lines.push('')
  }
  return lines.join('\n').trim()
}
