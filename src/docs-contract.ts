// PARITY_SPEC: docs/feature-parity/web-docs-and-sheets-suite.md
import { arkmeMarkdownTree } from './markdown.js'
import { textLinkRuns } from './text-link-parser.js'

export interface ArkmeDocsLinkTarget {
  url: string
  canonicalUrl: string
  environment: 'prod' | 'test'
  kind: 'node' | 'share' | 'workspace'
  nodeId?: string
  recordUid?: string
  slug?: string
  threadId?: string
  teamJotmoId?: string
  spaceId?: string
}

export interface ArkmeDocsLinkPreview {
  resolved: boolean
  available: boolean
  reason?: string
  targetKind?: 'node' | 'share' | 'workspace' | string
  nodeId?: string
  nodeType?: 'folder' | 'doc' | 'sheet' | 'file' | string
  title?: string
  spaceId?: string
  spaceName?: string
  spaceKind?: string
  teamJotmoId?: string
  shareMode?: string
  isPublic?: boolean
  canOpen?: boolean
  openPath?: string
  canonicalUrl?: string
}

export interface ArkmeDocsNotification {
  id: string
  kind: string
  nodeId: string
  nodeType: string
  nodeTitle: string
  spaceId: string
  spaceName: string
  teamId?: number
  teamJotmoId?: string
  threadId: string
  threadStatus: string
  commentId: string
  actorId: number
  actorName: string
  quoteExcerpt?: string
  commentExcerpt: string
  isRead: boolean
  createdAtMillis: number
  openPath: string
}

export interface ArkmeDocsNotificationSummary {
  unreadCount: number
  latest?: ArkmeDocsNotification
}

export interface ArkmeDocsNotificationPage {
  items: ArkmeDocsNotification[]
  unreadCount: number
}

export interface ArkmeDocsOpenInput {
  url?: string
  path?: string
  teamJotmoId?: string
  nodeId?: string
  threadId?: string
  /** Defaults to true for backwards compatibility; pass false when opening inside the Desktop Docs MiniApp window. */
  openInBrowser?: boolean
}

export interface ArkmeDocsOpenResult {
  url: string
  openedInBrowser: boolean
}

const DOCS_PROD_HOSTS = new Set(['docs.jotmo.cc'])
const DOCS_TEST_HOSTS = new Set(['jotmo-docs.senguo.me'])

/** Sanitize a docs web relative path (rejecting protocol-relative, backslash, and /sso redirect loops). */
export function sanitizeDocsOpenPath(raw?: string): string {
  if (!raw) return '/'
  if (/[\x00-\x1f\x7f\\]/.test(raw)) return '/'
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return '/'
  try {
    const resolved = new URL(trimmed, 'https://docs.jotmo.local')
    if (resolved.origin !== 'https://docs.jotmo.local') return '/'
    if (resolved.pathname === '/sso' || resolved.pathname.startsWith('/sso/')) return '/'
    return `${resolved.pathname}${resolved.search}${resolved.hash}`
  } catch {
    return '/'
  }
}

/** Parse trusted Jotmo Docs URLs (`docs.jotmo.cc` / `jotmo-docs.senguo.me`) without issuing any network call. */
export function parseDocsLinkTarget(raw: string): ArkmeDocsLinkTarget | undefined {
  if (raw.length > 4096 || /[\\\u0000-\u0020]/u.test(raw)) return undefined
  let url: URL
  try {
    url = new URL(/^https:\/\//iu.test(raw) ? raw : `https://${raw}`)
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return undefined
  const host = url.hostname.toLowerCase()
  const environment = DOCS_PROD_HOSTS.has(host) ? 'prod' : DOCS_TEST_HOSTS.has(host) ? 'test' : undefined
  if (!environment) return undefined

  const canonical = new URL(url.href)
  canonical.hash = ''
  const path = url.pathname.replace(/\/+$/, '') || '/'
  const threadId = (url.searchParams.get('thread') || url.searchParams.get('thread_id') || '').trim()
  const nodeId = (url.searchParams.get('node') || url.searchParams.get('node_id') || '').trim()
  const recordUid = (url.searchParams.get('record_uid') || '').trim()
  const teamJotmoId = (url.searchParams.get('team_jotmo_id') || '').trim()
  const spaceId = (url.searchParams.get('space') || url.searchParams.get('space_id') || '').trim()

  const shareMatch = /^\/share\/([A-Za-z0-9._-]{4,128})$/u.exec(path)
  if (shareMatch) {
    return {
      url: url.href,
      canonicalUrl: canonical.href,
      environment,
      kind: 'share',
      slug: shareMatch[1]!,
      ...(threadId ? { threadId } : {}),
    }
  }
  if (path !== '/' && !path.startsWith('/?')) {
    return undefined
  }
  if (nodeId || recordUid) {
    return {
      url: url.href,
      canonicalUrl: canonical.href,
      environment,
      kind: 'node',
      ...(nodeId ? { nodeId } : {}),
      ...(recordUid ? { recordUid } : {}),
      ...(threadId ? { threadId } : {}),
      ...(spaceId ? { spaceId } : {}),
    }
  }
  return {
    url: url.href,
    canonicalUrl: canonical.href,
    environment,
    kind: 'workspace',
    ...(teamJotmoId ? { teamJotmoId } : {}),
    ...(spaceId ? { spaceId } : {}),
  }
}

export function collectDocsLinkTargets(text: string, format: 'plain' | 'markdown', max = 5): ArkmeDocsLinkTarget[] {
  if (!text) return []
  const found = new Map<string, ArkmeDocsLinkTarget>()
  const add = (href: string) => {
    if (found.size >= max) return
    const target = parseDocsLinkTarget(href)
    if (target && !found.has(target.canonicalUrl)) {
      found.set(target.canonicalUrl, target)
    }
  }
  if (format === 'plain') {
    for (const run of textLinkRuns(text)) {
      if (run.kind === 'link') add(run.href)
    }
    return [...found.values()]
  }
  type Node = ReturnType<typeof arkmeMarkdownTree> & { identifier?: string; children?: Node[] }
  const tree = arkmeMarkdownTree(text) as Node
  const definitions = new Map<string, string>()
  const index = (node: Node) => {
    if (node.type === 'definition' && node.identifier && node.url) definitions.set(node.identifier.toLowerCase(), node.url)
    node.children?.forEach(index)
  }
  index(tree)
  const visit = (node: Node) => {
    if (node.type === 'definition') return
    if (node.type === 'link' || node.type === 'linkReference') {
      const url = node.url ?? definitions.get(node.identifier?.toLowerCase() ?? '') ?? ''
      add(url)
      return
    }
    if (node.type === 'text') {
      for (const run of textLinkRuns(node.value ?? '')) {
        if (run.kind === 'link') add(run.href)
      }
    }
    node.children?.forEach(visit)
  }
  visit(tree)
  return [...found.values()]
}

export function docsReturnPathFromInput(input: ArkmeDocsOpenInput = {}): string {
  if (input.url) {
    const parsed = parseDocsLinkTarget(input.url)
    if (parsed) {
      const u = new URL(parsed.url)
      return sanitizeDocsOpenPath(`${u.pathname}${u.search}${u.hash}`)
    }
  }
  const nodeId = (input.nodeId || '').trim()
  if (nodeId) {
    const q = new URLSearchParams({ node: nodeId })
    const threadId = (input.threadId || '').trim()
    if (threadId) q.set('thread', threadId)
    return `/?${q.toString()}`
  }
  const teamJotmoId = (input.teamJotmoId || '').trim()
  if (teamJotmoId) {
    return `/?team_jotmo_id=${encodeURIComponent(teamJotmoId)}`
  }
  return sanitizeDocsOpenPath(input.path)
}
