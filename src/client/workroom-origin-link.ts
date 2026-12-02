// PARITY_SPEC: docs/feature-parity/arko-desktop-delegation.md (跨端对齐必读：子会话来源超链接解析与双向回跳契约)
import type { ArkmeArkoDelegationOrigin } from '../types.js'

export interface ParsedWorkroomDelegatedPromptHeader {
  origin: ArkmeArkoDelegationOrigin
  kind: 'task' | 'follow_up'
  title: string
  remainingBody: string
}

const CANONICAL_HEADER_RE = /^来自\s*\[([^\]]+)\]\((arkme:\/\/workroom-origin(?:\?[^\s)]*)?)\)\s*的(委托任务|补充指令)[：:]?\s*(.*)$/
const LEGACY_HEADER_RE = /^\[来自([^\]]+?)\s*的(委托任务|补充指令)[：:]?\s*([^\]]*)\]$/

function sanitizeOriginLabel(raw: string, fallback = 'Arko 主对话'): string {
  const cleaned = raw.replace(/[\[\]()\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 48)
  return cleaned !== '' ? cleaned : fallback
}

export function parseWorkroomOriginDeepLink(
  rawUrl: string,
  fallbackLabel = 'Arko 主对话',
): ArkmeArkoDelegationOrigin | undefined {
  const trimmed = rawUrl.trim()
  if (!/^arkme:\/\/workroom-origin(?:[?#]|$)/i.test(trimmed)) return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol.toLowerCase() !== 'arkme:' || parsed.hostname.toLowerCase() !== 'workroom-origin') {
      return undefined
    }
    const surface = (parsed.searchParams.get('surface') ?? '').trim().toLowerCase() || 'arko_main'
    const rawSid = Number(parsed.searchParams.get('session_id') ?? '')
    const rawMid = Number(parsed.searchParams.get('message_id') ?? '')
    const runUid = (parsed.searchParams.get('run_uid') ?? '').trim()
    const targetUid = (parsed.searchParams.get('target_uid') ?? '').trim()
    const label = sanitizeOriginLabel(fallbackLabel)
    return {
      surface,
      label,
      ...(Number.isSafeInteger(rawSid) && rawSid > 0 ? { sessionId: rawSid } : {}),
      ...(Number.isSafeInteger(rawMid) && rawMid > 0 ? { messageId: rawMid } : {}),
      ...(runUid !== '' ? { runUid } : {}),
      ...(targetUid !== '' ? { targetUid } : {}),
    }
  } catch {
    return undefined
  }
}

export function buildWorkroomOriginDeepLink(origin: ArkmeArkoDelegationOrigin): string {
  const params = new URLSearchParams()
  params.set('surface', origin.surface.trim().toLowerCase() || 'arko_main')
  if (origin.sessionId !== undefined && Number.isSafeInteger(origin.sessionId) && origin.sessionId > 0) {
    params.set('session_id', String(origin.sessionId))
  }
  if (origin.messageId !== undefined && Number.isSafeInteger(origin.messageId) && origin.messageId > 0) {
    params.set('message_id', String(origin.messageId))
  }
  if (origin.runUid && origin.runUid.trim() !== '') {
    params.set('run_uid', origin.runUid.trim())
  }
  if (origin.targetUid && origin.targetUid.trim() !== '') {
    params.set('target_uid', origin.targetUid.trim())
  }
  return `arkme://workroom-origin?${params.toString()}`
}

export function parseWorkroomDelegatedPromptHeader(text: string): ParsedWorkroomDelegatedPromptHeader | undefined {
  const normalized = text.replace(/\r\n/g, '\n').replace(/^[ \t\n]+/, '')
  if (normalized === '') return undefined
  const nlIndex = normalized.indexOf('\n')
  const firstLine = (nlIndex >= 0 ? normalized.slice(0, nlIndex) : normalized).trim()
  const remainingBody = nlIndex >= 0 ? normalized.slice(nlIndex + 1).trim() : ''

  const canonical = CANONICAL_HEADER_RE.exec(firstLine)
  if (canonical !== null) {
    const label = (canonical[1] ?? '').trim()
    const link = (canonical[2] ?? '').trim()
    const kindToken = canonical[3] ?? ''
    const title = (canonical[4] ?? '').trim()
    const origin = parseWorkroomOriginDeepLink(link, label)
    if (origin === undefined) return undefined
    return {
      origin,
      kind: kindToken === '补充指令' ? 'follow_up' : 'task',
      title,
      remainingBody,
    }
  }

  const legacy = LEGACY_HEADER_RE.exec(firstLine)
  if (legacy !== null) {
    const label = (legacy[1] ?? '').trim() || '手机主对话 Arko'
    const kindToken = legacy[2] ?? ''
    const title = (legacy[3] ?? '').trim()
    return {
      origin: { surface: 'arko_main', label },
      kind: kindToken === '补充指令' ? 'follow_up' : 'task',
      title,
      remainingBody,
    }
  }

  return undefined
}

const ORIGIN_LINK_STYLE = 'color:#2563eb;font-weight:600;text-decoration:underline;text-underline-offset:2px;cursor:pointer;'

/**
 * Intercepts `arkme://workroom-origin` links and upgrades unrendered plain-text
 * delegation headers inside the embedded same-origin DSH harness document so
 * users can click straight back to the originating conversation & message.
 */
export function enhanceHarnessOriginLinks(
  doc: Document,
  onOpenOrigin: (origin: ArkmeArkoDelegationOrigin) => void,
): () => void {
  const onClick = (event: MouseEvent) => {
    const target = event.target
    const ElementCtor = doc.defaultView?.Element ?? globalThis.Element
    if (!ElementCtor || !(target instanceof ElementCtor)) return
    const anchor = target.closest('a[href^="arkme://workroom-origin"]')
    if (!anchor) return
    const href = anchor.getAttribute('href') ?? ''
    const label = (anchor.getAttribute('data-arkme-origin-label') ?? anchor.textContent ?? '').replace(/\s*↗$/, '').trim()
    const origin = parseWorkroomOriginDeepLink(href, label)
    if (origin === undefined) return
    event.preventDefault()
    event.stopPropagation()
    onOpenOrigin(origin)
  }

  const upgradePlainTextInSubtree = (root: Node) => {
    const NodeFilterRef = doc.defaultView?.NodeFilter ?? globalThis.NodeFilter
    const NodeCtor = doc.defaultView?.Node ?? globalThis.Node
    if (!NodeFilterRef || !NodeCtor) return
    const candidates: Text[] = []
    if (root.nodeType === NodeCtor.TEXT_NODE) {
      const textNode = root as Text
      const parent = textNode.parentElement
      const value = textNode.nodeValue ?? ''
      if (parent && !parent.closest('a,button,textarea,input,[contenteditable="true"],[data-arkme-origin-enhanced="1"],script,style')
        && (value.includes('的委托任务') || value.includes('的补充指令'))) {
        candidates.push(textNode)
      }
    } else {
      const walker = doc.createTreeWalker(root, NodeFilterRef.SHOW_TEXT)
      let current = walker.nextNode() as Text | null
      while (current !== null) {
        const parent = current.parentElement
        if (parent && !parent.closest('a,button,textarea,input,[contenteditable="true"],[data-arkme-origin-enhanced="1"],script,style')) {
          const value = current.nodeValue ?? ''
          if (value.includes('的委托任务') || value.includes('的补充指令')) {
            candidates.push(current)
          }
        }
        current = walker.nextNode() as Text | null
      }
    }
    for (const textNode of candidates) {
      const value = textNode.nodeValue ?? ''
      const parsed = parseWorkroomDelegatedPromptHeader(value)
      if (parsed === undefined) continue
      const parent = textNode.parentElement
      if (!parent) continue
      const frag = doc.createDocumentFragment()
      const wrapper = doc.createElement('span')
      wrapper.setAttribute('data-arkme-origin-enhanced', '1')
      wrapper.append(doc.createTextNode('来自 '))
      const link = doc.createElement('a')
      link.setAttribute('href', buildWorkroomOriginDeepLink(parsed.origin))
      link.setAttribute('data-arkme-origin-link', 'true')
      link.setAttribute('data-arkme-origin-label', parsed.origin.label)
      link.setAttribute('style', ORIGIN_LINK_STYLE)
      link.textContent = `${parsed.origin.label} ↗`
      wrapper.append(link)
      const suffix = parsed.kind === 'follow_up' ? ' 的补充指令' : ' 的委托任务'
      wrapper.append(doc.createTextNode(parsed.title !== '' ? `${suffix}：${parsed.title}` : `${suffix}：`))
      frag.append(wrapper)
      if (parsed.remainingBody !== '') {
        frag.append(doc.createTextNode(`\n\n${parsed.remainingBody}`))
      }
      textNode.replaceWith(frag)
    }
  }

  doc.addEventListener('click', onClick, true)
  const pendingRoots = new Set<Node>()
  let scheduled = false
  const flushPending = () => {
    scheduled = false
    const roots = [...pendingRoots]
    pendingRoots.clear()
    for (const node of roots) {
      if (node.isConnected) upgradePlainTextInSubtree(node)
    }
  }
  const observer = new (doc.defaultView?.MutationObserver ?? MutationObserver)(records => {
    for (const rec of records) {
      for (const added of rec.addedNodes) {
        pendingRoots.add(added)
      }
    }
    if (pendingRoots.size === 0 || scheduled) return
    scheduled = true
    const win = doc.defaultView
    if (win && typeof win.requestAnimationFrame === 'function') {
      win.requestAnimationFrame(flushPending)
    } else {
      flushPending()
    }
  })
  if (doc.body) {
    observer.observe(doc.body, { childList: true, subtree: true })
    upgradePlainTextInSubtree(doc.body)
  } else if (doc.documentElement) {
    observer.observe(doc.documentElement, { childList: true, subtree: true })
  }
  return () => {
    doc.removeEventListener('click', onClick, true)
    observer.disconnect()
    pendingRoots.clear()
  }
}
