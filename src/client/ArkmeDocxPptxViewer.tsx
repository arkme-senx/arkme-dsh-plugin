// PARITY_SPEC: docs/feature-parity/multi-format-inline-preview.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { arkmeTheme } from './arkme-theme.js'
import { tr } from './locale.js'
import type {
  ParsedDocxDocument,
  ParsedPptxDocument,
  RichEmbeddedImage,
  RichTable,
  RichTextRun,
} from './rich-file-preview.js'
import {
  copyPlainTextSafe,
  richToolbarActiveButtonStyle,
  richToolbarButtonStyle,
  RichViewerHeader,
  RichViewerStatusBanners,
  type RichViewerShellProps,
} from './rich-viewer-chrome.js'

export interface ArkmeDocxPptxViewerProps extends RichViewerShellProps {
  document: ParsedDocxDocument | ParsedPptxDocument
}

function useEmbeddedImageUrls(images: ReadonlyMap<string, RichEmbeddedImage>): ReadonlyMap<string, string> {
  const [urls, setUrls] = useState<Map<string, string>>(() => new Map())

  useEffect(() => {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof Blob === 'undefined') {
      setUrls(new Map())
      return
    }
    const created = new Map<string, string>()
    for (const [id, img] of images.entries()) {
      const copy = new Uint8Array(img.bytes.byteLength)
      copy.set(img.bytes)
      created.set(id, URL.createObjectURL(new Blob([copy], { type: img.mimeType })))
    }
    setUrls(created)
    return () => {
      for (const u of created.values()) URL.revokeObjectURL(u)
    }
  }, [images])

  return urls
}

function highlightTextFragment(text: string, queryLower: string): ReactNode {
  if (queryLower === '') return text
  const lower = text.toLowerCase()
  if (!lower.includes(queryLower)) return text
  const out: ReactNode[] = []
  let pos = 0
  let key = 0
  while (pos < text.length) {
    const hit = lower.indexOf(queryLower, pos)
    if (hit < 0) {
      out.push(text.slice(pos))
      break
    }
    if (hit > pos) out.push(text.slice(pos, hit))
    out.push(
      <mark key={key++} style={{ background: 'rgba(245, 158, 11, 0.42)', color: 'inherit', borderRadius: 2, padding: '0 1px' }}>
        {text.slice(hit, hit + queryLower.length)}
      </mark>,
    )
    pos = hit + queryLower.length
  }
  return out
}

function renderRuns(runs: readonly RichTextRun[], queryLower: string): ReactNode {
  return runs.map((run, idx) => {
    const style: CSSProperties = {}
    if (run.bold) style.fontWeight = 600
    if (run.italic) style.fontStyle = 'italic'
    const decorations: string[] = []
    if (run.underline) decorations.push('underline')
    if (run.strike) decorations.push('line-through')
    if (decorations.length > 0) style.textDecoration = decorations.join(' ')
    if (run.color) style.color = run.color
    if (run.code) {
      style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
      style.fontSize = '0.92em'
      style.padding = '1px 4px'
      style.borderRadius = 4
      style.background = 'rgba(128,128,128,0.14)'
    }
    const content = highlightTextFragment(run.text, queryLower)
    if (run.href) {
      return (
        <a
          key={idx}
          href={run.href}
          target="_blank"
          rel="noopener noreferrer"
          style={{ ...style, color: 'var(--dsw-alias-state-business-primary, #3964fe)', textDecoration: 'underline' }}
        >
          {content}
        </a>
      )
    }
    return <span key={idx} style={style}>{content}</span>
  })
}

function RichTableView({ table, queryLower }: { table: RichTable; queryLower: string }) {
  return (
    <div style={{ overflowX: 'auto', margin: '10px 0' }}>
      <table style={{
        width: '100%',
        borderCollapse: 'collapse',
        fontSize: 13,
        lineHeight: 1.5,
        border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.24))',
      }}>
        <tbody>
          {table.rows.map((row, rIdx) => (
            <tr key={rIdx} style={{ background: rIdx === 0 ? 'rgba(128,128,128,.08)' : undefined }}>
              {row.map((cell, cIdx) => {
                const Tag = cell.isHeader ? 'th' : 'td'
                return (
                  <Tag
                    key={cIdx}
                    colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                    rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                    style={{
                      border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.22))',
                      padding: '6px 10px',
                      textAlign: 'left',
                      verticalAlign: 'top',
                      fontWeight: cell.isHeader ? 600 : 400,
                      whiteSpace: 'pre-wrap',
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {renderRuns(cell.runs, queryLower)}
                  </Tag>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function ArkmeDocxPptxViewer(props: ArkmeDocxPptxViewerProps) {
  const { document: doc } = props
  const imageUrls = useEmbeddedImageUrls(doc.images)
  const [searchQuery, setSearchQuery] = useState('')
  const [showNotes, setShowNotes] = useState(true)
  const [copied, setCopied] = useState(false)
  const [matchCursor, setMatchCursor] = useState(0)
  const itemRefs = useRef(new Map<number, HTMLElement>())

  const queryLower = searchQuery.trim().toLowerCase()

  const matchingIndices = useMemo(() => {
    if (queryLower === '') return []
    const hits: number[] = []
    if (doc.kind === 'docx') {
      doc.blocks.forEach((b, idx) => {
        const text = b.type === 'table'
          ? b.table.rows.map(r => r.map(c => c.text).join(' ')).join(' ')
          : b.type === 'image' ? b.alt : b.text
        if (text.toLowerCase().includes(queryLower)) hits.push(idx)
      })
    } else {
      doc.slides.forEach((s, idx) => {
        const combined = [
          s.title,
          ...s.blocks.map(b => b.type === 'paragraph' ? b.text : b.type === 'table' ? b.table.rows.map(r => r.map(c => c.text).join(' ')).join(' ') : b.alt),
          s.notes,
        ].join(' ').toLowerCase()
        if (combined.includes(queryLower)) hits.push(idx)
      })
    }
    return hits
  }, [doc, queryLower])

  const safeCursor = matchingIndices.length === 0 ? 0 : ((matchCursor % matchingIndices.length) + matchingIndices.length) % matchingIndices.length
  const activeHitIndex = matchingIndices.length > 0 ? matchingIndices[safeCursor] : undefined

  const jumpMatch = (delta: number) => {
    if (matchingIndices.length === 0) return
    const next = ((safeCursor + delta) % matchingIndices.length + matchingIndices.length) % matchingIndices.length
    setMatchCursor(next)
    const target = itemRefs.current.get(matchingIndices[next]!)
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  const handleCopy = async () => {
    const ok = await copyPlainTextSafe(doc.plainText)
    if (ok) {
      setCopied(true)
      props.onNotify?.('已复制文本内容', 'success')
      setTimeout(() => setCopied(false), 1500)
    } else {
      props.onNotify?.('复制失败', 'error')
    }
  }

  const subtitle = doc.kind === 'docx'
    ? `${props.sizeLabel} · Word 文档 · ${doc.blocks.length} 个内容块`
    : `${props.sizeLabel} · PPT 轻预览 · 共 ${doc.totalSlides} 页`

  return (
    <div data-arkme-rich-viewer={doc.kind} style={{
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
        subtitle={subtitle}
        extraControls={(
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <input
                type="search"
                aria-label={tr('搜索文档内容')}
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
                    {matchingIndices.length === 0 ? '0/0' : `${safeCursor + 1}/${matchingIndices.length}`}
                  </span>
                  <button type="button" aria-label={tr('上一处匹配')} onClick={() => jumpMatch(-1)} disabled={matchingIndices.length === 0} style={{ ...richToolbarButtonStyle, padding: '0 6px' }}>↑</button>
                  <button type="button" aria-label={tr('下一处匹配')} onClick={() => jumpMatch(1)} disabled={matchingIndices.length === 0} style={{ ...richToolbarButtonStyle, padding: '0 6px' }}>↓</button>
                </>
              )}
            </div>
            {doc.kind === 'pptx' && (
              <button
                type="button"
                onClick={() => setShowNotes(v => !v)}
                style={showNotes ? richToolbarActiveButtonStyle : richToolbarButtonStyle}
              >
                {showNotes ? tr('隐藏备注') : tr('显示备注')}
              </button>
            )}
            <button type="button" onClick={() => { void handleCopy() }} style={richToolbarButtonStyle}>
              {copied ? tr('已复制') : tr('复制全文')}
            </button>
          </>
        )}
      />

      {doc.kind === 'pptx' && (
        <div role="status" style={{
          padding: '6px 14px',
          fontSize: 12,
          background: 'rgba(57, 100, 254, 0.10)',
          color: arkmeTheme.tertiary,
          borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.16))',
          flexShrink: 0,
        }}>
          {tr('轻量浏览模式（本地离线提取文本、表格、图片与讲稿备注）；如需查看完整版式与动画，请点击右上角「本机打开」')}
        </div>
      )}

      {doc.truncated && (
        <div role="status" style={{
          padding: '6px 14px',
          fontSize: 12,
          background: 'rgba(245, 158, 11, 0.14)',
          color: '#b45309',
          borderBottom: '1px solid rgba(245, 158, 11, 0.25)',
          flexShrink: 0,
        }}>
          {tr('文档内容较长，为保障流畅浏览已截断后半部分，请点击「本机打开」查看完整文件')}
        </div>
      )}

      <RichViewerStatusBanners statusMessage={props.statusMessage} errorMessage={props.errorMessage} />

      <div style={{ flex: '1 1 0', minHeight: 0, overflow: 'auto', padding: '18px 20px 32px' }}>
        {doc.kind === 'docx' ? (
          <article style={{
            maxWidth: 780,
            margin: '0 auto',
            fontSize: 14.5,
            lineHeight: 1.75,
            color: arkmeTheme.text,
          }}>
            {doc.blocks.length === 0 ? (
              <div style={{ textAlign: 'center', color: arkmeTheme.tertiary, padding: '48px 0' }}>{tr('文档中暂无可展示的正文内容')}</div>
            ) : doc.blocks.map((block, idx) => {
              const hitStyle: CSSProperties = activeHitIndex === idx ? { outline: '2px solid rgba(245, 158, 11, 0.6)', borderRadius: 6, padding: '2px 4px' } : {}
              const setRef = (el: HTMLElement | null) => {
                if (el) itemRefs.current.set(idx, el)
                else itemRefs.current.delete(idx)
              }
              if (block.type === 'heading') {
                const sizes = [22, 19, 17, 15.5, 14.5, 14]
                return (
                  <div
                    key={idx}
                    ref={setRef}
                    role="heading"
                    aria-level={block.level}
                    style={{
                      fontSize: sizes[block.level - 1] ?? 15,
                      fontWeight: 700,
                      margin: block.level <= 2 ? '20px 0 10px' : '14px 0 8px',
                      lineHeight: 1.4,
                      ...hitStyle,
                    }}
                  >
                    {renderRuns(block.runs, queryLower)}
                  </div>
                )
              }
              if (block.type === 'list-item') {
                return (
                  <div
                    key={idx}
                    ref={setRef}
                    style={{
                      display: 'flex',
                      gap: 8,
                      margin: '4px 0',
                      paddingLeft: 12 + block.level * 18,
                      ...hitStyle,
                    }}
                  >
                    <span style={{ color: arkmeTheme.tertiary, flex: 'none' }}>{block.ordered ? '•' : '·'}</span>
                    <div style={{ flex: '1 1 auto', minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                      {renderRuns(block.runs, queryLower)}
                    </div>
                  </div>
                )
              }
              if (block.type === 'table') {
                return (
                  <div key={idx} ref={setRef} style={hitStyle}>
                    <RichTableView table={block.table} queryLower={queryLower} />
                  </div>
                )
              }
              if (block.type === 'image') {
                const src = imageUrls.get(block.imageId)
                if (!src) return null
                return (
                  <div key={idx} ref={setRef} style={{ margin: '12px 0', textAlign: 'center', ...hitStyle }}>
                    <img src={src} alt={block.alt} style={{ maxWidth: '100%', maxHeight: 460, borderRadius: 6, objectFit: 'contain' }} />
                  </div>
                )
              }
              return (
                <p
                  key={idx}
                  ref={setRef}
                  style={{
                    margin: '0 0 10px',
                    textAlign: block.align,
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    ...hitStyle,
                  }}
                >
                  {renderRuns(block.runs, queryLower)}
                </p>
              )
            })}
          </article>
        ) : (
          <div style={{ maxWidth: 860, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
            {doc.slides.map((slide, idx) => {
              const isHit = activeHitIndex === idx
              return (
                <section
                  key={slide.index}
                  ref={el => {
                    if (el) itemRefs.current.set(idx, el)
                    else itemRefs.current.delete(idx)
                  }}
                  style={{
                    borderRadius: 12,
                    border: isHit
                      ? '2px solid rgba(245, 158, 11, 0.7)'
                      : '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.22))',
                    background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,.05))',
                    padding: '16px 20px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: arkmeTheme.text }}>
                      {highlightTextFragment(slide.title, queryLower)}
                    </h3>
                    <span style={{
                      fontSize: 11,
                      padding: '2px 8px',
                      borderRadius: 999,
                      background: 'rgba(128,128,128,.14)',
                      color: arkmeTheme.tertiary,
                      fontVariantNumeric: 'tabular-nums',
                      flex: 'none',
                    }}>
                      {slide.index} / {doc.totalSlides}
                    </span>
                  </div>

                  {slide.blocks.length === 0 ? (
                    <div style={{ fontSize: 13, color: arkmeTheme.tertiary }}>{tr('（本页无提取出的文本或图片）')}</div>
                  ) : slide.blocks.map((block, bIdx) => {
                    if (block.type === 'table') {
                      return <RichTableView key={bIdx} table={block.table} queryLower={queryLower} />
                    }
                    if (block.type === 'image') {
                      const src = imageUrls.get(block.imageId)
                      if (!src) return null
                      return (
                        <div key={bIdx} style={{ textAlign: 'center' }}>
                          <img src={src} alt={block.alt} style={{ maxWidth: '100%', maxHeight: 380, borderRadius: 6, objectFit: 'contain' }} />
                        </div>
                      )
                    }
                    return (
                      <div
                        key={bIdx}
                        style={{
                          display: 'flex',
                          gap: 8,
                          paddingLeft: block.level * 16,
                          fontSize: 14,
                          lineHeight: 1.65,
                        }}
                      >
                        {block.bullet && <span style={{ color: arkmeTheme.tertiary, flex: 'none' }}>•</span>}
                        <div style={{ flex: '1 1 auto', minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                          {renderRuns(block.runs, queryLower)}
                        </div>
                      </div>
                    )
                  })}

                  {showNotes && slide.notes !== '' && (
                    <div style={{
                      marginTop: 4,
                      padding: '8px 12px',
                      borderRadius: 8,
                      background: 'rgba(128,128,128,.08)',
                      borderLeft: '3px solid var(--dsw-alias-state-business-primary, #3964fe)',
                      fontSize: 12.5,
                      lineHeight: 1.6,
                      color: arkmeTheme.tertiary,
                      whiteSpace: 'pre-wrap',
                    }}>
                      <strong style={{ color: arkmeTheme.text }}>{tr('演讲者备注：')}</strong>
                      {highlightTextFragment(slide.notes, queryLower)}
                    </div>
                  )}
                </section>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

export default ArkmeDocxPptxViewer
