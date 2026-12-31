// PARITY_SPEC: docs/feature-parity/contact-remark-unified.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)

export const CONTACT_REMARK_MAX_GRAPHEMES = 40
export const CONTACT_REMARK_LEGACY_MAX_CHARS = 100
export const CONTACT_REMARK_MAX_BATCH_IDS = 200

export type ContactRemarkAction = 'set' | 'clear'
export type ContactRemarkSourceKind =
  | 'direct_chat'
  | 'contact'
  | 'group_member'
  | 'team_visitor'
  | 'team_colleague'

export type ContactRemarkOutcome = 'updated' | 'idempotent' | 'revision_conflict'

export interface ContactRemarkValidationOk {
  ok: true
  action: ContactRemarkAction
  remark: string
  graphemeCount: number
}

export interface ContactRemarkValidationError {
  ok: false
  code:
    | 'remark-invalid-type'
    | 'remark-invalid-action'
    | 'remark-control-char'
    | 'remark-empty'
    | 'remark-clear-non-empty'
    | 'remark-too-long'
  message: string
}

export type ContactRemarkValidationResult = ContactRemarkValidationOk | ContactRemarkValidationError

let cachedSegmenter: Intl.Segmenter | undefined | null = null

function graphemeSegmenter(): Intl.Segmenter | undefined {
  if (cachedSegmenter !== null) return cachedSegmenter
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      cachedSegmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
      return cachedSegmenter
    }
  } catch {
    // Fallback below if runtime Intl.Segmenter is unavailable or rejects locale options.
  }
  cachedSegmenter = undefined
  return undefined
}

/** Counts UAX #29 extended grapheme clusters (matching Swift String.count / Kotlin / Go). */
export function countContactRemarkGraphemes(text: string): number {
  if (text === '') return 0
  const segmenter = graphemeSegmenter()
  if (segmenter !== undefined) {
    let count = 0
    for (const _segment of segmenter.segment(text)) count += 1
    return count
  }
  return Array.from(text).length
}

/** Rejects C0 (0x00-0x1F) and C1 (0x7F-0x9F) control characters including \\n, \\r, \\t. */
export function hasContactRemarkControlChar(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0)
    if (code !== undefined && (code < 0x20 || (code >= 0x7f && code <= 0x9f))) {
      return true
    }
  }
  return false
}

/**
 * Normalizes a UI remark draft. Empty trimmed text becomes action="clear", remark="".
 * For legacy pending-phone contacts pass maxGraphemes=100 (code-point compatible).
 */
export function normalizeContactRemarkInput(
  raw: string,
  options: { allowClear?: boolean; maxGraphemes?: number } = {},
): ContactRemarkValidationResult {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'remark-invalid-type', message: '备注必须为文本' }
  }
  if (hasContactRemarkControlChar(raw)) {
    return { ok: false, code: 'remark-control-char', message: '备注不能包含换行、制表符等控制字符' }
  }
  const trimmed = raw.trim()
  if (trimmed === '') {
    if (options.allowClear === false) {
      return { ok: false, code: 'remark-empty', message: '备注不能为空；如需清空请使用清除操作' }
    }
    return { ok: true, action: 'clear', remark: '', graphemeCount: 0 }
  }
  const max = options.maxGraphemes ?? CONTACT_REMARK_MAX_GRAPHEMES
  const count = max === CONTACT_REMARK_LEGACY_MAX_CHARS
    ? Array.from(trimmed).length
    : countContactRemarkGraphemes(trimmed)
  if (count > max) {
    return { ok: false, code: 'remark-too-long', message: `备注名最多 ${String(max)} 个字符` }
  }
  return { ok: true, action: 'set', remark: trimmed, graphemeCount: count }
}

/**
 * Strict validator for POST /api/v1/chats/contacts/remarks/set and Arko tool calls.
 * Requires explicit action="set"|"clear"; clear requires empty remark "".
 */
export function validateContactRemarkWrite(input: {
  action: unknown
  remark: unknown
}): ContactRemarkValidationResult {
  if (input.action !== 'set' && input.action !== 'clear') {
    return { ok: false, code: 'remark-invalid-action', message: '备注操作必须为 set 或 clear' }
  }
  if (typeof input.remark !== 'string') {
    return { ok: false, code: 'remark-invalid-type', message: '备注必须为文本' }
  }
  if (input.action === 'clear') {
    if (input.remark !== '') {
      return { ok: false, code: 'remark-clear-non-empty', message: '清除备注时 remark 必须为空字符串' }
    }
    return { ok: true, action: 'clear', remark: '', graphemeCount: 0 }
  }
  return normalizeContactRemarkInput(input.remark, {
    allowClear: false,
    maxGraphemes: CONTACT_REMARK_MAX_GRAPHEMES,
  })
}

export function formatContactRemarkChangeSummary(
  nickname: string,
  previousRemark: string,
  nextRemark: string,
): string {
  const cleanName = nickname.trim() || '联系人'
  const prevLabel = previousRemark.trim() || '无'
  const nextLabel = nextRemark.trim() || '已清空'
  return `${cleanName} / ${prevLabel} → ${nextLabel}（仅自己可见）`
}
