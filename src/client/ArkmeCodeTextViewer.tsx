// PARITY_SPEC: docs/feature-parity/multi-format-inline-preview.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { arkmeTheme } from './arkme-theme.js'
import { tr } from './locale.js'
import type { ParsedTextCodeDocument } from './rich-file-preview.js'
import {
  copyPlainTextSafe,
  richToolbarActiveButtonStyle,
  richToolbarButtonStyle,
  RichViewerHeader,
  RichViewerStatusBanners,
  type RichViewerShellProps,
} from './rich-viewer-chrome.js'

export interface ArkmeCodeTextViewerProps extends RichViewerShellProps {
  document: ParsedTextCodeDocument
}

const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'def', 'default',
  'defer', 'delete', 'do', 'elif', 'else', 'enum', 'export', 'extends', 'false', 'finally',
  'fn', 'for', 'from', 'func', 'function', 'go', 'guard', 'if', 'impl', 'import', 'in',
  'interface', 'let', 'match', 'new', 'nil', 'none', 'null', 'package', 'private', 'pub',
  'public', 'return', 'select', 'static', 'struct', 'switch', 'throw', 'true', 'try', 'type',
  'typeof', 'undefined', 'use', 'var', 'void', 'where', 'while', 'with', 'yield',
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'ORDER', 'GROUP', 'BY', 'LIMIT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'TABLE', 'AND', 'OR', 'NOT', 'AS',
])

const TOKEN_PATTERN = /(\/\/.*$|#.*$|--.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/gu

function renderHighlightedLine(line: string, language: string, queryLower: string): ReactNode {
  if (queryLower !== '') {
    const lower = line.toLowerCase()
    if (lower.includes(queryLower)) {
      const parts: ReactNode[] = []
      let pos = 0
      let key = 0
      while (pos < line.length) {
        const hit = lower.indexOf(queryLower, pos)
        if (hit < 0) {
          parts.push(line.slice(pos))
          break
        }
        if (hit > pos) parts.push(line.slice(pos, hit))
        parts.push(
          <mark key={key++} style={{ background: 'rgba(245, 158, 11, 0.42)', color: 'inherit', borderRadius: 2, padding: '0 1px' }}>
            {line.slice(hit, hit + queryLower.length)}
          </mark>,
        )
        pos = hit + queryLower.length
      }
      return parts
    }
  }

  if (language === 'plain' || language === 'log' || line.length > 1000) {
    return line
  }
  if (language === 'diff') {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      return <span style={{ color: '#16a34a' }}>{line}</span>
    }
    if (line.startsWith('-') && !line.startsWith('---')) {
      return <span style={{ color: '#dc2626' }}>{line}</span>
    }
    if (line.startsWith('@@')) {
      return <span style={{ color: '#2563eb' }}>{line}</span>
    }
    return line
  }

  const out: ReactNode[] = []
  let last = 0
  let key = 0
  TOKEN_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = TOKEN_PATTERN.exec(line)) !== null) {
    const start = match.index
    const token = match[0]!
    if (start > last) out.push(line.slice(last, start))

    let color: string | undefined
    if (token.startsWith('//') || (token.startsWith('#') && (language === 'python' || language === 'yaml' || language === 'shell' || language === 'toml' || language === 'ini')) || (token.startsWith('--') && language === 'sql')) {
      color = 'var(--dsw-alias-label-tertiary, #7f8794)'
    } else if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) {
      const after = line.slice(start + token.length).trimStart()
      color = (language === 'json' && after.startsWith(':')) ? '#2563eb' : '#15803d'
    } else if (/^\d/u.test(token)) {
      color = '#c2410c'
    } else if (CODE_KEYWORDS.has(token) || (language === 'sql' && CODE_KEYWORDS.has(token.toUpperCase()))) {
      color = '#7c3aed'
    }

    if (color !== undefined) {
      out.push(<span key={key++} style={{ color }}>{token}</span>)
    } else {
      out.push(token)
    }
    last = start + token.length
  }
  if (last < line.length) out.push(line.slice(last))
  return out
}

export function ArkmeCodeTextViewer(props: ArkmeCodeTextViewerProps) {
  const { document: doc } = props
  const [prettyMode, setPrettyMode] = useState(doc.canFormatJson)
  const [wrapLines, setWrapLines] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [matchCursor, setMatchCursor] = useState(0)
  const [copied, setCopied] = useState(false)
  const rowRefs = useRef(new Map<number, HTMLDivElement>())

  const activeText = prettyMode && doc.prettyJson !== undefined ? doc.prettyJson : doc.text
  const lines = useMemo(() => activeText.split('\n'), [activeText])
  const queryLower = searchQuery.trim().toLowerCase()

  const matchingLineIndices = useMemo(() => {
    if (queryLower === '') return []
    const hits: number[] = []
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]!.toLowerCase().includes(queryLower)) hits.push(i)
    }
    return hits
  }, [lines, queryLower])

  const safeCursor = matchingLineIndices.length === 0 ? 0 : ((matchCursor % matchingLineIndices.length) + matchingLineIndices.length) % matchingLineIndices.length
  const activeMatchLine = matchingLineIndices.length > 0 ? matchingLineIndices[safeCursor] : undefined

  const jumpMatch = (delta: number) => {
    if (matchingLineIndices.length === 0) return
    const next = ((safeCursor + delta) % matchingLineIndices.length + matchingLineIndices.length) % matchingLineIndices.length
    setMatchCursor(next)
    const targetLine = matchingLineIndices[next]!
    const el = rowRefs.current.get(targetLine)
    el?.scrollIntoView({ block: 'center' })
  }

  const handleCopy = async () => {
    const ok = await copyPlainTextSafe(activeText)
    if (ok) {
      setCopied(true)
      props.onNotify?.('已复制全文', 'success')
      setTimeout(() => setCopied(false), 1500)
    } else {
      props.onNotify?.('复制失败', 'error')
    }
  }

  const languageBadge = doc.language.toUpperCase()

  return (
    <div data-arkme-rich-viewer="text-code" style={{
      display: 'flex',
      flexDirection: 'column',
      width: '100%',
      height: '100%',
      minHeight: 0,
      minWidth: 0,
      background: arkmeTheme.menu,
      color: arkmeTheme.text,
    }}>
      <RichViewerHeader
        props={props}
        subtitle={`${props.sizeLabel} · ${languageBadge} · ${doc.encoding} · ${lines.length} 行`}
        extraControls={(
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <input
                type="search"
                aria-label={tr('搜索文本内容')}
                placeholder={tr('搜索内容…')}
                value={searchQuery}
                onChange={e => { setSearchQuery(e.target.value); setMatchCursor(0) }}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    jumpMatch(e.shiftKey ? -1 : 1)
                  }
                }}
                style={{
                  width: 150,
                  height: 28,
                  padding: '0 8px',
                  borderRadius: 6,
                  border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.24))',
                  background: 'var(--dsw-alias-bg-layer-1, transparent)',
                  color: arkmeTheme.text,
                  fontSize: 12,
                  outline: 'none',
                }}
              />
              {queryLower !== '' && (
                <>
                  <span style={{ fontSize: 11, color: arkmeTheme.tertiary, fontVariantNumeric: 'tabular-nums', minWidth: 34, textAlign: 'center' }}>
                    {matchingLineIndices.length === 0 ? '0/0' : `${safeCursor + 1}/${matchingLineIndices.length}`}
                  </span>
                  <button type="button" aria-label={tr('上一处匹配')} onClick={() => jumpMatch(-1)} disabled={matchingLineIndices.length === 0} style={{ ...richToolbarButtonStyle, padding: '0 6px' }}>↑</button>
                  <button type="button" aria-label={tr('下一处匹配')} onClick={() => jumpMatch(1)} disabled={matchingLineIndices.length === 0} style={{ ...richToolbarButtonStyle, padding: '0 6px' }}>↓</button>
                </>
              )}
            </div>
            {doc.canFormatJson && (
              <button
                type="button"
                onClick={() => setPrettyMode(v => !v)}
                style={prettyMode ? richToolbarActiveButtonStyle : richToolbarButtonStyle}
              >
                {prettyMode ? tr('已格式化 JSON') : tr('格式化 JSON')}
              </button>
            )}
            <button
              type="button"
              onClick={() => setWrapLines(v => !v)}
              style={wrapLines ? richToolbarActiveButtonStyle : richToolbarButtonStyle}
            >
              {wrapLines ? tr('自动换行') : tr('横向滚动')}
            </button>
            <button type="button" onClick={() => { void handleCopy() }} style={richToolbarButtonStyle}>
              {copied ? tr('已复制') : tr('复制全文')}
            </button>
          </>
        )}
      />

      {doc.truncated && (
        <div role="status" style={{
          padding: '6px 14px',
          fontSize: 12,
          background: 'rgba(245, 158, 11, 0.14)',
          color: '#b45309',
          borderBottom: '1px solid rgba(245, 158, 11, 0.25)',
          flexShrink: 0,
        }}>
          {tr('文件行数或体积较大，仅预览前 {v0} 行（共 {v1} 行），查看完整文件请点击「本机打开」', { v0: lines.length, v1: doc.totalLines })}
        </div>
      )}

      <RichViewerStatusBanners statusMessage={props.statusMessage} errorMessage={props.errorMessage} />

      <div style={{
        flex: '1 1 0',
        minHeight: 0,
        overflow: 'auto',
        padding: '10px 0',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
        fontSize: 12.5,
        lineHeight: 1.55,
      }}>
        {lines.map((line, idx) => {
          const isActiveHit = activeMatchLine === idx
          return (
            <div
              key={idx}
              ref={el => {
                if (el) rowRefs.current.set(idx, el)
                else rowRefs.current.delete(idx)
              }}
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                padding: '0 14px 0 0',
                background: isActiveHit ? 'rgba(245, 158, 11, 0.18)' : undefined,
              }}
            >
              <span style={{
                width: 52,
                flex: 'none',
                paddingRight: 12,
                textAlign: 'right',
                userSelect: 'none',
                color: arkmeTheme.tertiary,
                fontSize: 11,
                fontVariantNumeric: 'tabular-nums',
              }}>
                {idx + 1}
              </span>
              <span style={{
                flex: '1 1 auto',
                minWidth: 0,
                whiteSpace: wrapLines ? 'pre-wrap' : 'pre',
                overflowWrap: wrapLines ? 'anywhere' : 'normal',
              }}>
                {line === '' ? '\u00a0' : renderHighlightedLine(line, doc.language, queryLower)}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default ArkmeCodeTextViewer
