// PARITY_SPEC: docs/feature-parity/arko-universal-task-mount.md

export const DESKTOP_TASK_FORM_CODE_RE = /^[A-Za-z0-9_-]{6,32}$/

export interface DesktopExtractedTaskFormLink {
  code: string
  rawUrl: string
  source: 'web' | 'universal' | 'scheme'
}

export interface DesktopTaskFormLinkExtraction {
  links: DesktopExtractedTaskFormLink[]
  hasExtraText: boolean
  remainingText: string
}

const ALLOWLISTED_HOSTS = new Set<string>([
  'app.jotmo.cc',
  'jotmo.cc',
  'www.jotmo.cc',
  'jotmo-app.senguo.me',
  'jiwo.cc',
  'www.jiwo.cc',
  'app.jiwo.cc',
  'web.jiwo.cc',
  'jotmo-web.senguo.me',
  'arkme.cc',
  'www.arkme.cc',
  'app.arkme.cc',
])

const TRAILING_PUNCT_RE = /[),.;:!?\u3002\uff0c\uff01\uff1f\uff1b\uff1a\u3001\u300b\u300d\u300f\u201d\u2019\u3011\uff09\]}>"']+$/
const CANDIDATE_URL_RE = /(?:https?:\/\/[^\s\u3000\u4e00-\u9fff\u3400-\u4dbf\uff00-\uffef"'<>()[\]{}\u3001\u3002\uff0c\uff01\uff1f\uff1b\uff1a\u300a\u300b\u300c\u300d\u300e\u300f\u3010\u3011\uff08\uff09]+|jotmo:\/\/action\?[^\s\u3000\u4e00-\u9fff\u3400-\u4dbf\uff00-\uffef"'<>()[\]{}\u3001\u3002\uff0c\uff01\uff1f\uff1b\uff1a\u300a\u300b\u300c\u300d\u300e\u300f\u3010\u3011\uff08\uff09]+)/gi

export function isValidDesktopTaskShareCode(code: string): boolean {
  return DESKTOP_TASK_FORM_CODE_RE.test((code || '').trim())
}

export function parseDesktopTaskFormLink(rawInput: string): DesktopExtractedTaskFormLink | null {
  const cleaned = (rawInput || '').trim().replace(TRAILING_PUNCT_RE, '')
  if (!cleaned) return null
  let parsed: URL
  try {
    parsed = new URL(cleaned)
  } catch {
    return null
  }
  const protocol = parsed.protocol.toLowerCase()
  if (protocol === 'jotmo:') {
    const host = parsed.hostname.toLowerCase()
    const path = parsed.pathname.replace(/^\/+|\/+$/g, '').toLowerCase()
    if (host !== 'action' || path !== '') return null
    const type = (parsed.searchParams.get('type') || '').trim()
    const code = (parsed.searchParams.get('code') || '').trim()
    if (type !== 'openTaskForm' || !isValidDesktopTaskShareCode(code)) return null
    return { code, rawUrl: cleaned, source: 'scheme' }
  }
  if (protocol !== 'https:') return null
  const host = parsed.hostname.toLowerCase()
  if (!ALLOWLISTED_HOSTS.has(host)) return null
  const path = parsed.pathname.replace(/\/+$/, '')
  const fMatch = /^\/f\/([A-Za-z0-9_-]{6,32})$/.exec(path)
  if (fMatch?.[1] && isValidDesktopTaskShareCode(fMatch[1])) {
    return { code: fMatch[1], rawUrl: cleaned, source: 'web' }
  }
  if (path === '/app/jump' || path === '/jotmo/jump') {
    const type = (parsed.searchParams.get('type') || '').trim()
    const code = (parsed.searchParams.get('code') || '').trim()
    if (type === 'openTaskForm' && isValidDesktopTaskShareCode(code)) {
      return { code, rawUrl: cleaned, source: 'universal' }
    }
  }
  return null
}

export function extractDesktopTaskFormLinks(text: string): DesktopTaskFormLinkExtraction {
  const input = (text || '').trim()
  if (!input) return { links: [], hasExtraText: false, remainingText: '' }
  const links: DesktopExtractedTaskFormLink[] = []
  const seen = new Set<string>()
  let stripped = input
  for (const candidate of input.match(CANDIDATE_URL_RE) || []) {
    const parsed = parseDesktopTaskFormLink(candidate)
    if (!parsed) continue
    stripped = stripped.replace(parsed.rawUrl, ' ')
    if (!seen.has(parsed.code)) {
      seen.add(parsed.code)
      links.push(parsed)
    }
  }
  const remainingText = stripped.replace(/\s+/g, ' ').trim()
  const meaningful = remainingText
    .replace(/[),.;:!?。，！？；：、《》「」『』”’】）\]}>"'~·—\-_]+/g, '')
    .trim()
  return { links, hasExtraText: meaningful.length > 0, remainingText: meaningful.length > 0 ? remainingText : '' }
}
