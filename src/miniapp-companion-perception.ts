// PARITY_SPEC: docs/feature-parity/arko-desktop-floating-companion.md
/**
 * Shared browser/Node helpers for Jotmo Floating Arko 4-layer MiniApp perception:
 * - Layer 1: Bounded (<15ms target, <=500 nodes) read-only redacted DOM semantic probe
 * - Layer 2: Declarative `window.mp.companion.setState / clearState` atomic contract
 * - Layer 3: Session-scoped in-memory `activity_semantic_v1 -> recent_signals` ring buffer
 * - Privacy: `strict_isolated` multi-layer block, `data-arko-ignore`, and free-text PII redaction
 */

export const COMPANION_DOM_PROBE_PROTOCOL_VERSION = 1
export const COMPANION_DOM_PROBE_MAX_NODES = 500
export const COMPANION_DOM_PROBE_MAX_TEXT_CHARS = 1050
export const COMPANION_DOM_PROBE_MAX_ACTIONS = 18
export const COMPANION_DOM_PROBE_TIME_BUDGET_MS = 10
export const COMPANION_DOM_PROBE_HOST_TIMEOUT_MS = 50

export const COMPANION_STATE_MAX_VIEW_RUNES = 120
export const COMPANION_STATE_MAX_SUMMARY_RUNES = 400
export const COMPANION_STATE_MAX_KEYS = 24
export const COMPANION_STATE_MAX_KEY_RUNES = 64
export const COMPANION_STATE_MAX_VALUE_RUNES = 120

export const COMPANION_SIGNAL_MAX_ITEMS = 8
export const COMPANION_SIGNAL_MAX_PROACTIVE = 2
export const COMPANION_SIGNAL_TTL_MS = 120_000
export const COMPANION_SIGNAL_COLLAPSE_WINDOW_MS = 2_000
export const COMPANION_SIGNAL_MAX_RUNES = 160

const SENSITIVE_KEY_RE = /(password|passwd|token|secret|auth|authorization|cookie|api[_-]?key|private[_-]?key|access[_-]?token|refresh[_-]?token|card|cvv|pin|otp|credential|验证码|密码|密钥|口令)/i
const ACTIVITY_KIND_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/
const ACTIVITY_STATUS_ALLOWED = new Set([
  'completed', 'succeeded', 'success', 'done', 'failed', 'error', 'abandoned',
  'cancelled', 'canceled', 'paused', 'resumed', 'started', 'running', 'skipped',
  'ok', 'saved', 'deleted', 'updated', 'created', 'submitted',
])

const PII_BEARER_RE = /\b(?:Bearer\s+[A-Za-z0-9._-]{16,}|sk-[A-Za-z0-9_-]{16,})\b/gi
const PII_EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const PII_LONG_DIGITS_OR_ID_RE = /(?<!\d)\d{12,}[Xx]?(?!\d)/g
const PII_CN_MOBILE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/g

export interface CompanionDeclarativeState {
  view: string
  summary: string
  state: Record<string, string>
  updatedAt: number
}

export interface CompanionSemanticDOMProbeSnapshot {
  route: string
  title: string
  render_mode: 'dom' | 'hybrid' | 'canvas_game'
  modal_summary: string
  screen_summary: string
  visible_actions: string[]
  state_snapshot: Record<string, string>
  has_large_canvas: boolean
  truncated: boolean
}

export function isCompanionSensitiveKey(raw: string): boolean {
  const s = String(raw || '').trim()
  if (!s) return false
  return SENSITIVE_KEY_RE.test(s)
}

export function truncateRunes(raw: string, maxRunes: number): string {
  if (maxRunes <= 0) return ''
  const chars = Array.from(raw)
  return chars.length <= maxRunes ? raw : chars.slice(0, maxRunes).join('')
}

/**
 * Normalizes untrusted text for companion context: escapes XML angle brackets,
 * strips control characters, redacts obvious PII patterns, and caps length by runes.
 */
export function redactCompanionFreeText(raw: unknown, maxRunes: number): string {
  if (typeof raw !== 'string') return ''
  const cleaned = raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return ''
  const redacted = cleaned
    .replace(PII_BEARER_RE, '[redacted]')
    .replace(PII_EMAIL_RE, '[redacted]')
    .replace(PII_LONG_DIGITS_OR_ID_RE, '[redacted]')
    .replace(PII_CN_MOBILE_RE, '[redacted]')
    .replace(/</g, '＜')
    .replace(/>/g, '＞')
    .trim()
  return truncateRunes(redacted, maxRunes)
}

function sanitizeSafeRoute(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  const hashIdx = trimmed.indexOf('#')
  const rawPath = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed
  const rawHash = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : ''
  const pathPart = rawPath.split('?')[0] ?? ''
  const hashPart = rawHash.split('?')[0] ?? ''
  const combined = hashPart ? `${pathPart}#${hashPart}` : pathPart
  return redactCompanionFreeText(combined, 120)
}

/**
 * Atomically validates Layer 2 `window.mp.companion.setState(payload)` matching iOS semantics.
 */
export function sanitizeCompanionStatePayload(raw: unknown): CompanionDeclarativeState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const src = raw as Record<string, unknown>
  const view = redactCompanionFreeText(src.view, COMPANION_STATE_MAX_VIEW_RUNES)
  const summary = redactCompanionFreeText(src.summary, COMPANION_STATE_MAX_SUMMARY_RUNES)
  const state: Record<string, string> = {}
  let count = 0
  if (src.state && typeof src.state === 'object' && !Array.isArray(src.state)) {
    for (const [k, v] of Object.entries(src.state as Record<string, unknown>)) {
      if (count >= COMPANION_STATE_MAX_KEYS) break
      const cleanKey = truncateRunes(String(k || '').trim(), COMPANION_STATE_MAX_KEY_RUNES)
      if (!cleanKey || isCompanionSensitiveKey(cleanKey)) continue
      let valStr = ''
      if (typeof v === 'string') valStr = v
      else if (typeof v === 'number' && Number.isFinite(v)) valStr = String(v)
      else if (typeof v === 'boolean') valStr = v ? 'true' : 'false'
      else continue
      const cleanVal = redactCompanionFreeText(valStr, COMPANION_STATE_MAX_VALUE_RUNES)
      if (!cleanVal) continue
      state[cleanKey] = cleanVal
      count += 1
    }
  }
  return {
    view,
    summary,
    state,
    updatedAt: Date.now(),
  }
}

/**
 * Strictly validates an untrusted Layer 1 DOM semantic probe result posted from sandbox iframe.
 */
export function sanitizeSemanticDOMProbeResult(raw: unknown): CompanionSemanticDOMProbeSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const rawMode = typeof obj.render_mode === 'string' ? obj.render_mode.trim() : 'dom'
  const render_mode: 'dom' | 'hybrid' | 'canvas_game' =
    rawMode === 'canvas_game' || rawMode === 'hybrid' ? rawMode : 'dom'
  const visible_actions: string[] = []
  const seenActions = new Set<string>()
  if (Array.isArray(obj.visible_actions)) {
    for (const item of obj.visible_actions) {
      if (visible_actions.length >= COMPANION_DOM_PROBE_MAX_ACTIONS) break
      const clean = redactCompanionFreeText(item, 48)
      if (!clean || isCompanionSensitiveKey(clean) || seenActions.has(clean)) continue
      seenActions.add(clean)
      visible_actions.push(clean)
    }
  }
  const state_snapshot: Record<string, string> = {}
  let stateCount = 0
  if (obj.state_snapshot && typeof obj.state_snapshot === 'object' && !Array.isArray(obj.state_snapshot)) {
    for (const [k, v] of Object.entries(obj.state_snapshot as Record<string, unknown>)) {
      if (stateCount >= COMPANION_STATE_MAX_KEYS) break
      const cleanKey = truncateRunes(String(k || '').trim(), COMPANION_STATE_MAX_KEY_RUNES)
      if (!cleanKey || isCompanionSensitiveKey(cleanKey)) continue
      if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') continue
      if (typeof v === 'number' && !Number.isFinite(v)) continue
      const cleanVal = redactCompanionFreeText(String(v), COMPANION_STATE_MAX_VALUE_RUNES)
      if (!cleanVal) continue
      state_snapshot[cleanKey] = cleanVal
      stateCount += 1
    }
  }
  return {
    route: sanitizeSafeRoute(obj.route),
    title: redactCompanionFreeText(obj.title, 80),
    render_mode,
    modal_summary: redactCompanionFreeText(obj.modal_summary, 300),
    screen_summary: redactCompanionFreeText(obj.screen_summary, 1150),
    visible_actions,
    state_snapshot,
    has_large_canvas: obj.has_large_canvas === true,
    truncated: obj.truncated === true,
  }
}

export interface CompanionActivitySignalInput {
  method: string
  params: Record<string, unknown>
  responseData?: Record<string, unknown> | undefined
  ok: boolean
  queued: boolean
  granted: boolean
  nowMs?: number
}

interface CompanionActivitySignalEntry {
  summary: string
  count: number
  lastAtMs: number
}

function formatBoundedActivityMetrics(raw: unknown): string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ''
  const parts: string[] = []
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (parts.length >= 3) break
    const key = String(k || '').trim().slice(0, 32)
    if (!key || !/^[a-zA-Z0-9_.-]+$/.test(key) || isCompanionSensitiveKey(key)) continue
    if (typeof v === 'number' && Number.isFinite(v)) {
      parts.push(`${key}=${v}`)
    } else if (typeof v === 'boolean') {
      parts.push(`${key}=${v ? 'true' : 'false'}`)
    }
  }
  return parts.join(',')
}

/**
 * Formats an already-accepted `mp.activity.begin|emit|end` call into a bounded,
 * zero-PII semantic signal summary matching `activity_semantic_v1` conventions.
 */
export function formatCompanionActivitySignal(
  input: CompanionActivitySignalInput,
  fallbackKind?: string,
): string | null {
  if (!input.ok || !input.queued || !input.granted) return null
  const verb = input.method === 'mp.activity.begin'
    ? '开始'
    : input.method === 'mp.activity.emit'
      ? '操作'
      : input.method === 'mp.activity.end'
        ? '结束'
        : ''
  if (!verb) return null
  const rawKind = typeof input.params.kind === 'string' && input.params.kind.trim() !== ''
    ? input.params.kind.trim().toLowerCase()
    : (fallbackKind ? fallbackKind.trim().toLowerCase() : '')
  const safeKind = ACTIVITY_KIND_RE.test(rawKind) ? rawKind : (input.method === 'mp.activity.end' ? 'activity' : '')
  if (!safeKind) return null
  const segments: string[] = [`${verb} ${safeKind}`]
  const rawStatus = typeof input.params.status === 'string' ? input.params.status.trim().toLowerCase() : ''
  if (rawStatus && ACTIVITY_STATUS_ALLOWED.has(rawStatus)) {
    segments.push(`状态=${rawStatus}`)
  }
  const safeSummary = redactCompanionFreeText(input.params.summary, 80)
  if (safeSummary && !isCompanionSensitiveKey(safeSummary)) {
    segments.push(safeSummary)
  }
  const metricsStr = formatBoundedActivityMetrics(input.params.metrics)
  if (metricsStr) {
    segments.push(metricsStr)
  }
  return truncateRunes(segments.join('；'), COMPANION_SIGNAL_MAX_RUNES)
}

export interface CompanionActivitySignalRingBuffer {
  append(input: CompanionActivitySignalInput): boolean
  snapshot(nowMs?: number, limit?: number): string[]
  clear(): void
}

/**
 * Session-scoped in-memory ring buffer for recent `activity_semantic_v1` signals.
 * Zero persistence, TTL=120s, cap=8, adjacent identical summaries within 2s collapse with `(×N)`.
 */
export function createCompanionActivitySignalBuffer(): CompanionActivitySignalRingBuffer {
  const entries: CompanionActivitySignalEntry[] = []
  const activityKindById = new Map<string, string>()

  const prune = (nowMs: number) => {
    const cutoff = nowMs - COMPANION_SIGNAL_TTL_MS
    while (entries.length > 0 && entries[0]!.lastAtMs < cutoff) {
      entries.shift()
    }
    while (entries.length > COMPANION_SIGNAL_MAX_ITEMS) {
      entries.shift()
    }
  }

  return {
    append(input: CompanionActivitySignalInput): boolean {
      const respActId = typeof input.responseData?.activity_id === 'string' ? input.responseData.activity_id.trim() : ''
      const paramActId = typeof input.params.activity_id === 'string' ? input.params.activity_id.trim() : ''
      const activityId = respActId || paramActId
      const rawKind = typeof input.params.kind === 'string' ? input.params.kind.trim().toLowerCase() : ''
      const mappedKind = activityId ? activityKindById.get(activityId) : undefined
      const summary = formatCompanionActivitySignal(input, mappedKind)
      if (!summary) return false
      if (input.method === 'mp.activity.begin' && activityId && ACTIVITY_KIND_RE.test(rawKind)) {
        activityKindById.set(activityId, rawKind)
        if (activityKindById.size > 32) {
          const oldestKey = activityKindById.keys().next().value
          if (oldestKey !== undefined) activityKindById.delete(oldestKey)
        }
      } else if (input.method === 'mp.activity.end' && activityId) {
        activityKindById.delete(activityId)
      }
      const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
      prune(nowMs)
      const tail = entries[entries.length - 1]
      if (tail && tail.summary === summary && nowMs - tail.lastAtMs >= 0 && nowMs - tail.lastAtMs <= COMPANION_SIGNAL_COLLAPSE_WINDOW_MS) {
        tail.count += 1
        tail.lastAtMs = nowMs
        return true
      }
      entries.push({ summary, count: 1, lastAtMs: nowMs })
      prune(nowMs)
      return true
    },
    snapshot(nowMs = Date.now(), limit = COMPANION_SIGNAL_MAX_ITEMS): string[] {
      prune(nowMs)
      const cap = Math.max(0, Math.min(COMPANION_SIGNAL_MAX_ITEMS, limit))
      if (cap === 0) return []
      return entries.slice(-cap).map((item) => {
        const text = item.count > 1 ? `${item.summary} (×${item.count})` : item.summary
        return truncateRunes(text, COMPANION_SIGNAL_MAX_RUNES)
      })
    },
    clear() {
      entries.length = 0
      activityKindById.clear()
    },
  }
}

/**
 * Merges session activity signals with proactive Arko remarks within the 8-item wire ceiling,
 * reserving at most `maxProactive` slots so proactive remarks never crowd out real user actions.
 */
export function mergeCompanionRecentSignals(
  activitySignals: readonly string[],
  proactiveSignals: readonly string[] = [],
  maxTotal = COMPANION_SIGNAL_MAX_ITEMS,
  maxProactive = COMPANION_SIGNAL_MAX_PROACTIVE,
): string[] {
  const cap = Math.max(0, Math.min(COMPANION_SIGNAL_MAX_ITEMS, maxTotal))
  if (cap === 0) return []
  const cleanProactive = proactiveSignals
    .map((s) => redactCompanionFreeText(s, COMPANION_SIGNAL_MAX_RUNES))
    .filter(Boolean)
    .slice(0, Math.min(cap, Math.max(0, maxProactive)))
  const actBudget = Math.max(0, cap - cleanProactive.length)
  const cleanActivity = activitySignals
    .map((s) => redactCompanionFreeText(s, COMPANION_SIGNAL_MAX_RUNES))
    .filter(Boolean)
    .slice(-actBudget)
  return [...cleanActivity, ...cleanProactive].slice(-cap)
}

export function composeMiniAppCompanionContextParts(input: {
  declarative: CompanionDeclarativeState | null
  probeSnapshot: CompanionSemanticDOMProbeSnapshot | null
  fallbackTitle: string
  fallbackDescription?: string | undefined
}): {
  title: string
  summary: string
  stateSnapshot: Record<string, string>
  pageViewSuffix: string
} {
  const decl = input.declarative
  const probe = input.probeSnapshot
  const summaryPieces: string[] = []
  if (decl?.summary) summaryPieces.push(decl.summary)
  if (probe?.screen_summary && probe.screen_summary !== decl?.summary) {
    // Avoid duplicating decl.summary if a legacy runtime probe still prefixed it.
    const probeText = decl?.summary && probe.screen_summary.startsWith(decl.summary)
      ? probe.screen_summary.slice(decl.summary.length).replace(/^[；;\s|]+/, '')
      : probe.screen_summary
    if (probeText) summaryPieces.push(probeText)
  }
  if (probe?.has_large_canvas) {
    summaryPieces.push('（当前界面包含较大 Canvas/图表区域，若需视觉细节可由用户显式发起截图）')
  }
  const summary = summaryPieces.join('；').trim() || (
    input.fallbackDescription
      ? `桌面端即我小程序「${input.fallbackTitle}」：${input.fallbackDescription}`
      : `桌面端即我小程序「${input.fallbackTitle}」`
  )
  // Layer 2 host declarative state is strictly authoritative (never merged with stale iframe probe copies).
  const stateSnapshot = decl?.state ? { ...decl.state } : {}
  return {
    title: decl?.view || probe?.title || input.fallbackTitle,
    summary,
    stateSnapshot,
    pageViewSuffix: decl?.view ? decl.view.slice(0, 48) : '',
  }
}

/**
 * Returns a self-contained ES5 JS evaluator injected into the sandboxed MiniApp iframe.
 * Executes synchronously with hard node/text/time budgets, zero pixel reads, zero layout thrash,
 * `data-arko-ignore` subtree exclusion, sensitive input skipping, and basic PII redaction.
 */
export function buildDesktopCompanionDOMProbeEvaluatorSource(): string {
  return `function (opts) {
  try {
    var cfg = opts || {};
    var maxNodes = typeof cfg.maxNodes === 'number' && cfg.maxNodes > 0 ? Math.min(500, cfg.maxNodes) : ${COMPANION_DOM_PROBE_MAX_NODES};
    var maxText = typeof cfg.maxText === 'number' && cfg.maxText > 0 ? Math.min(1050, cfg.maxText) : ${COMPANION_DOM_PROBE_MAX_TEXT_CHARS};
    var maxActions = typeof cfg.maxActions === 'number' && cfg.maxActions > 0 ? Math.min(18, cfg.maxActions) : ${COMPANION_DOM_PROBE_MAX_ACTIONS};
    var maxTimeMs = typeof cfg.maxTimeMs === 'number' && cfg.maxTimeMs > 0 ? Math.min(12, cfg.maxTimeMs) : ${COMPANION_DOM_PROBE_TIME_BUDGET_MS};
    var nowFn = (typeof performance !== 'undefined' && performance && typeof performance.now === 'function')
      ? function () { return performance.now(); }
      : function () { return Date.now(); };
    var startMs = nowFn();
    var deadline = startMs + maxTimeMs;
    var truncated = false;
    var vw = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 390;
    var vh = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 844;
    var sensitiveRe = /password|passwd|token|secret|auth|cookie|api[_-]?key|private[_-]?key|card|cvv|pin|otp|credential|验证码|密码|密钥|口令/i;
    var skipTags = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, SVG: 1, PATH: 1, TEMPLATE: 1, META: 1, LINK: 1 };
    function redact(s, maxLen) {
      var t = String(s || '').replace(/[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F]/g, ' ').replace(/\\s+/g, ' ').trim();
      if (!t) return '';
      t = t
        .replace(/\\b(?:Bearer\\s+[A-Za-z0-9._-]{16,}|sk-[A-Za-z0-9_-]{16,})\\b/gi, '[redacted]')
        .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}/g, '[redacted]')
        .replace(/\\d{12,}[Xx]?/g, '[redacted]')
        .replace(/1[3-9]\\d{9}/g, '[redacted]')
        .replace(/</g, '＜')
        .replace(/>/g, '＞');
      return t.length > maxLen ? t.slice(0, maxLen) : t;
    }
    function isSkippedTag(el) {
      var tn = String(el.tagName || '').toUpperCase();
      return !!skipTags[tn] || el.namespaceURI === 'http://www.w3.org/2000/svg';
    }
    function isEditableNode(el) {
      if (!el || el.nodeType !== 1) return false;
      if (el.isContentEditable === true) return true;
      var ce = el.getAttribute ? el.getAttribute('contenteditable') : null;
      if (ce !== null && String(ce).toLowerCase() !== 'false') return true;
      return false;
    }
    function shouldIgnoreNode(el) {
      if (!el || el.nodeType !== 1) return true;
      if (el.hidden || el.getAttribute('aria-hidden') === 'true') return true;
      if (el.hasAttribute('data-arko-ignore') || el.hasAttribute('data-sensitive') || el.hasAttribute('data-sentry-block')) return true;
      if (isSkippedTag(el)) return true;
      var st = window.getComputedStyle ? window.getComputedStyle(el) : null;
      if (st && (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') <= 0.05)) return true;
      return false;
    }
    function isVisibleBox(el) {
      if (shouldIgnoreNode(el)) return false;
      var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (!r || r.width <= 1 || r.height <= 1) return false;
      return r.bottom >= -20 && r.top <= vh + 20 && r.right >= -20 && r.left <= vw + 20;
    }
    function isSensitiveField(el) {
      if (!el || el.nodeType !== 1) return false;
      var type = String(el.type || '').toLowerCase();
      if (type === 'password' || type === 'hidden' || type === 'email' || type === 'tel') return true;
      var ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
      if (ac.indexOf('password') !== -1 || ac.indexOf('one-time-code') !== -1 || ac.indexOf('cc-') !== -1) return true;
      var meta = [el.name, el.id, el.placeholder, el.getAttribute('aria-label')].join(' ');
      return sensitiveRe.test(meta);
    }
    function directText(el, maxLen) {
      var direct = '';
      for (var cn = el.firstChild; cn; cn = cn.nextSibling) {
        if (cn.nodeType === 3 && cn.nodeValue) direct += cn.nodeValue + ' ';
      }
      return redact(direct, maxLen);
    }
    var visited = 0;
    function collectSafeText(root, maxChars) {
      var parts = [];
      var seen = {};
      var used = 0;
      var stack = [root];
      while (stack.length > 0 && visited < maxNodes && used < maxChars) {
        if (nowFn() >= deadline) { truncated = true; break; }
        var cur = stack.pop();
        visited++;
        if (!cur || cur.nodeType !== 1) continue;
        if (shouldIgnoreNode(cur)) continue;
        var ctag = String(cur.tagName || '').toUpperCase();
        if (ctag === 'INPUT' || ctag === 'TEXTAREA' || ctag === 'SELECT') {
          if (!isSensitiveField(cur)) {
            var fl = redact(cur.getAttribute('aria-label') || cur.placeholder || cur.name || '', 32);
            var fv = (ctag === 'SELECT' && cur.selectedIndex >= 0 && cur.options && cur.options[cur.selectedIndex])
              ? redact(cur.options[cur.selectedIndex].text, 36)
              : '';
            var fs = fl && fv ? (fl + ':' + fv) : fl;
            if (fs && !seen[fs]) { seen[fs] = 1; parts.push(fs); used += fs.length + 1; }
          }
          continue;
        }
        if (isEditableNode(cur)) continue;
        var dt = directText(cur, 120);
        if (dt && !seen[dt]) { seen[dt] = 1; parts.push(dt); used += dt.length + 1; }
        if (cur.children && cur.children.length) {
          for (var ci = cur.children.length - 1; ci >= 0; ci--) {
            if (stack.length < maxNodes) stack.push(cur.children[ci]);
          }
        }
      }
      return redact(parts.join(' '), maxChars);
    }

    var modalParts = [];
    var modalSeen = {};
    var modalNodes = document.querySelectorAll ? document.querySelectorAll('dialog[open],[role="dialog"],[aria-modal="true"]') : [];
    for (var mi = 0; mi < modalNodes.length && modalParts.length < 4 && visited < maxNodes; mi++) {
      if (nowFn() >= deadline) { truncated = true; break; }
      var mn = modalNodes[mi];
      if (!isVisibleBox(mn)) continue;
      var mt = collectSafeText(mn, 240);
      if (mt && !modalSeen[mt]) { modalSeen[mt] = 1; modalParts.push(mt); }
    }

    var textParts = [];
    var textSeen = {};
    var textChars = 0;
    var actions = [];
    var actionSeen = {};
    var dataContexts = [];
    var hasLargeCanvas = false;
    var headingText = '';
    var stack = document.body ? [document.body] : [];
    while (stack.length > 0 && visited < maxNodes) {
      if (nowFn() >= deadline) { truncated = true; break; }
      var el = stack.pop();
      visited++;
      if (!el || el.nodeType !== 1) continue;
      var tag = String(el.tagName || '').toUpperCase();
      if (shouldIgnoreNode(el)) continue;
      if (el !== document.body) {
        var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        var inView = !!(r && r.width > 1 && r.height > 1 && r.bottom >= -20 && r.top <= vh + 20 && r.right >= -20 && r.left <= vw + 20);
        if (tag === 'CANVAS' && inView && r.width >= vw * 0.45 && r.height >= vh * 0.28) {
          hasLargeCanvas = true;
        }
        if (inView) {
          if (!headingText && (tag === 'H1' || tag === 'H2' || String(el.getAttribute('role') || '').toLowerCase() === 'heading')) {
            headingText = isEditableNode(el) ? '' : collectSafeText(el, 80);
          }
          var arkoAttr = el.getAttribute('data-arko-context');
          if (arkoAttr && dataContexts.length < 4) {
            var acClean = redact(arkoAttr, 160);
            if (acClean) dataContexts.push(acClean);
          }
          var role = String(el.getAttribute('role') || '').toLowerCase();
          var isAction = tag === 'BUTTON' || role === 'button' || role === 'tab' || role === 'switch' ||
            (tag === 'A' && el.hasAttribute('href')) ||
            (tag === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio' || el.type === 'submit' || el.type === 'button'));
          if (isAction && actions.length < maxActions) {
            if (!isSensitiveField(el)) {
              var label = redact(el.getAttribute('aria-label') || collectSafeText(el, 48) || el.value || '', 48);
              if (label && !sensitiveRe.test(label)) {
                var suffix = '';
                if (tag === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
                  suffix = el.checked ? '[已开启]' : '[未开启]';
                } else if (role === 'switch') {
                  suffix = el.getAttribute('aria-checked') === 'true' ? '[已开启]' : '[未开启]';
                } else if (role === 'tab' && el.getAttribute('aria-selected') === 'true') {
                  suffix = '[当前]';
                }
                var item = label + suffix;
                if (!actionSeen[item]) { actionSeen[item] = 1; actions.push(item); }
              }
            }
          } else if ((tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') && textChars < maxText) {
            if (!isSensitiveField(el)) {
              var fl2 = redact(el.getAttribute('aria-label') || el.placeholder || el.name || '', 32);
              var fv2 = (tag === 'SELECT' && el.selectedIndex >= 0 && el.options && el.options[el.selectedIndex])
                ? redact(el.options[el.selectedIndex].text, 36)
                : '';
              var fs2 = fl2 && fv2 ? (fl2 + ':' + fv2) : fl2;
              if (fs2 && !textSeen[fs2]) {
                textSeen[fs2] = 1;
                textParts.push(fs2);
                textChars += fs2.length + 2;
              }
            }
          } else if (textChars < maxText && !isEditableNode(el)) {
            var dt2 = directText(el, 120);
            if (dt2 && !textSeen[dt2]) {
              textSeen[dt2] = 1;
              textParts.push(dt2);
              textChars += dt2.length + 2;
            }
          }
        }
      }
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && !isEditableNode(el) && el.children && el.children.length) {
        for (var ci2 = el.children.length - 1; ci2 >= 0; ci2--) {
          if (stack.length < maxNodes) stack.push(el.children[ci2]);
        }
      }
    }
    if (stack.length > 0 && visited >= maxNodes) truncated = true;

    var rawPath = String((location && location.pathname) || '').split('?')[0];
    var rawHash = String((location && location.hash) || '').split('?')[0];
    // Pure Layer 1 DOM snapshot: desktop host owns authoritative Layer 2 window.mp.companion
    // state separately so probe results never resurrect cleared keys or duplicate decl.summary.
    var renderMode = 'dom';
    if (hasLargeCanvas) {
      renderMode = textChars < 140 ? 'canvas_game' : 'hybrid';
    }
    var summaryPieces = [];
    if (dataContexts.length) summaryPieces.push(dataContexts.join('；'));
    if (textParts.length) summaryPieces.push(textParts.join(' | '));
    var includeDecl = cfg.includeDeclarative === true;
    var decl = includeDecl && window.__jotmoCompanionState && typeof window.__jotmoCompanionState === 'object' ? window.__jotmoCompanionState : null;
    var declView = decl && typeof decl.view === 'string' ? redact(decl.view, 120) : '';
    var declSummary = decl && typeof decl.summary === 'string' ? redact(decl.summary, 400) : '';
    var declState = (decl && decl.state && typeof decl.state === 'object' && !Array.isArray(decl.state)) ? decl.state : {};
    if (declSummary) summaryPieces.unshift(declSummary);

    return {
      route: redact(rawPath + rawHash, 120),
      title: declView || headingText || redact(document.title, 80),
      render_mode: renderMode,
      modal_summary: modalParts.join(' | ').slice(0, 300),
      screen_summary: summaryPieces.join('；').slice(0, 1150),
      visible_actions: actions,
      state_snapshot: includeDecl ? declState : {},
      has_large_canvas: hasLargeCanvas,
      truncated: truncated
    };
  } catch (_) {
    return null;
  }
}`
}
