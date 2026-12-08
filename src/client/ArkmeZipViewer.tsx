// PARITY_SPEC: docs/feature-parity/multi-format-inline-preview.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { useEffect, useMemo, useState } from 'react'
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives'
import { ArkmeFileIcon } from './ArkmeFileIcon.js'
import { ArkmeSpreadsheetViewer } from './ArkmeSpreadsheetViewer.js'
import { ArkmeCodeTextViewer } from './ArkmeCodeTextViewer.js'
import { ArkmeDocxPptxViewer } from './ArkmeDocxPptxViewer.js'
import { ArkmePdfViewer } from './ArkmePdfViewer.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr } from './locale.js'
import { decodeSmartText, detectSafeRasterImageMime } from './ooxml-zip.js'
import { classifySpreadsheetFile, parseSpreadsheetBuffer, type ParsedSpreadsheet } from './spreadsheet-parser.js'
import {
  classifyRichPreviewFile,
  extractZipArchiveItemBytes,
  parseDocxBuffer,
  parsePptxBuffer,
  parseTextCodeBuffer,
  RichPreviewError,
  validatePdfBuffer,
  validateSvgBuffer,
  type ParsedDocxDocument,
  type ParsedPptxDocument,
  type ParsedTextCodeDocument,
  type ParsedZipArchive,
  type ZipArchiveItem,
} from './rich-file-preview.js'
import {
  richToolbarButtonStyle,
  RichViewerHeader,
  RichViewerStatusBanners,
  type RichViewerShellProps,
} from './rich-viewer-chrome.js'

export interface ArkmeZipViewerProps extends RichViewerShellProps {
  archive: ParsedZipArchive
}

const markdownLabels = { code: { copyLabel: '复制', copiedLabel: '复制成功' }, footnotes: '脚注' }
const markdownLabelProps = { labels: markdownLabels, codeLabels: markdownLabels.code }

function formatBytes(size: number): string {
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`
  if (size >= 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${size} B`
}

type InnerPreviewState =
  | { readonly kind: 'spreadsheet'; readonly workbook: ParsedSpreadsheet }
  | { readonly kind: 'pdf'; readonly bytes: Uint8Array }
  | { readonly kind: 'docx'; readonly doc: ParsedDocxDocument }
  | { readonly kind: 'pptx'; readonly doc: ParsedPptxDocument }
  | { readonly kind: 'text-code'; readonly doc: ParsedTextCodeDocument }
  | { readonly kind: 'markdown'; readonly text: string }
  | { readonly kind: 'image'; readonly bytes: Uint8Array; readonly mimeType: string }
  | { readonly kind: 'audio'; readonly bytes: Uint8Array; readonly mimeType: string }

function InnerBlobMedia({ bytes, mimeType, kind, alt }: { bytes: Uint8Array; mimeType: string; kind: 'image' | 'audio'; alt: string }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof Blob === 'undefined') return
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const objectUrl = URL.createObjectURL(new Blob([copy], { type: mimeType }))
    setUrl(objectUrl)
    return () => { URL.revokeObjectURL(objectUrl) }
  }, [bytes, mimeType])
  if (!url) return null
  if (kind === 'image') {
    return (
      <div style={{ flex: '1 1 0', minHeight: 0, display: 'grid', placeItems: 'center', overflow: 'auto', padding: 16 }}>
        <img src={url} alt={alt} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
      </div>
    )
  }
  return (
    <div style={{ flex: '1 1 0', minHeight: 0, display: 'grid', placeItems: 'center', padding: 24 }}>
      <audio src={url} controls style={{ width: 'min(420px, 100%)' }} />
    </div>
  )
}

function guessAudioMime(name: string): string | undefined {
  const ext = name.toLowerCase().split('.').pop()
  switch (ext) {
    case 'mp3': return 'audio/mpeg'
    case 'm4a': return 'audio/mp4'
    case 'wav': return 'audio/wav'
    case 'ogg':
    case 'oga': return 'audio/ogg'
    case 'flac': return 'audio/flac'
    case 'aac': return 'audio/aac'
    case 'opus': return 'audio/opus'
    default: return undefined
  }
}

export function ArkmeZipViewer(props: ArkmeZipViewerProps) {
  const { archive } = props
  const [filter, setFilter] = useState('')
  const [selectedItem, setSelectedItem] = useState<ZipArchiveItem>()
  const [innerState, setInnerState] = useState<InnerPreviewState>()
  const [innerLoading, setInnerLoading] = useState(false)
  const [innerError, setInnerError] = useState('')

  const filterLower = filter.trim().toLowerCase()
  const visibleItems = useMemo(() => {
    if (filterLower === '') return archive.items
    return archive.items.filter(item => item.path.toLowerCase().includes(filterLower))
  }, [archive.items, filterLower])

  useEffect(() => {
    setFilter('')
    setSelectedItem(undefined)
    setInnerState(undefined)
    setInnerLoading(false)
    setInnerError('')
  }, [archive])

  useEffect(() => {
    if (!selectedItem) {
      setInnerState(undefined)
      setInnerLoading(false)
      setInnerError('')
      return
    }
    const controller = new AbortController()
    setInnerState(undefined)
    setInnerError('')
    setInnerLoading(true)

    void (async () => {
      try {
        const entryBytes = await extractZipArchiveItemBytes(archive, selectedItem, controller.signal)
        controller.signal.throwIfAborted()
        const exactBuffer = entryBytes.buffer.slice(entryBytes.byteOffset, entryBytes.byteOffset + entryBytes.byteLength) as ArrayBuffer
        const name = selectedItem.name
        const ext = name.toLowerCase().split('.').pop() ?? ''

        const sheetKind = classifySpreadsheetFile(name)
        if (sheetKind === 'xlsx' || sheetKind === 'csv') {
          const workbook = await parseSpreadsheetBuffer(exactBuffer, name, '', controller.signal)
          if (!controller.signal.aborted) setInnerState({ kind: 'spreadsheet', workbook })
          return
        }
        if (ext === 'md' || ext === 'markdown') {
          if (entryBytes.byteLength > 2 * 1024 * 1024) {
            throw new RichPreviewError('too-large', 'Markdown 文件超过 2 MB 预览上限，请点击「本机打开」解压查看')
          }
          const decoded = decodeSmartText(entryBytes).text
          if (!controller.signal.aborted) setInnerState({ kind: 'markdown', text: decoded })
          return
        }
        const richKind = classifyRichPreviewFile(name)
        if (richKind === 'pdf') {
          const pdfBytes = validatePdfBuffer(exactBuffer)
          if (!controller.signal.aborted) setInnerState({ kind: 'pdf', bytes: pdfBytes })
          return
        }
        if (richKind === 'docx') {
          const doc = await parseDocxBuffer(exactBuffer, controller.signal)
          if (!controller.signal.aborted) setInnerState({ kind: 'docx', doc })
          return
        }
        if (richKind === 'pptx') {
          const doc = await parsePptxBuffer(exactBuffer, controller.signal)
          if (!controller.signal.aborted) setInnerState({ kind: 'pptx', doc })
          return
        }
        if (richKind === 'svg') {
          const svgBytes = validateSvgBuffer(exactBuffer)
          if (!controller.signal.aborted) setInnerState({ kind: 'image', bytes: svgBytes, mimeType: 'image/svg+xml' })
          return
        }
        if (richKind === 'text-code') {
          const doc = parseTextCodeBuffer(exactBuffer, name)
          if (!controller.signal.aborted) setInnerState({ kind: 'text-code', doc })
          return
        }
        const rasterMime = detectSafeRasterImageMime(entryBytes)
        if (rasterMime !== undefined) {
          if (!controller.signal.aborted) setInnerState({ kind: 'image', bytes: entryBytes, mimeType: rasterMime })
          return
        }
        const audioMime = guessAudioMime(name)
        if (audioMime !== undefined) {
          if (!controller.signal.aborted) setInnerState({ kind: 'audio', bytes: entryBytes, mimeType: audioMime })
          return
        }
        throw new RichPreviewError('invalid-format', '暂不支持在压缩包内预览此格式，请点击「本机打开」解压查看')
      } catch (error) {
        if (!controller.signal.aborted) {
          setInnerError(error instanceof Error && error.message ? error.message : '压缩包内文件预览失败')
        }
      } finally {
        if (!controller.signal.aborted) setInnerLoading(false)
      }
    })()

    return () => controller.abort()
  }, [archive, selectedItem])

  if (selectedItem !== undefined) {
    const goBack = () => {
      setSelectedItem(undefined)
      setInnerState(undefined)
      setInnerError('')
    }
    const innerSize = formatBytes(selectedItem.uncompressedSize)
    const innerShell: RichViewerShellProps = {
      fileName: selectedItem.path,
      mimeType: '',
      sizeLabel: innerSize,
      standalone: props.standalone,
      onClose: props.onClose,
      onBack: goBack,
      backLabel: tr('返回压缩包'),
      onNotify: props.onNotify,
    }

    if (innerState?.kind === 'spreadsheet') {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minHeight: 0 }}>
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '6px 12px',
            borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.16))',
            background: arkmeTheme.menu,
            flexShrink: 0,
          }}>
            <button type="button" onClick={goBack} style={richToolbarButtonStyle}>← {tr('返回压缩包')}</button>
            <span style={{ fontSize: 12, color: arkmeTheme.tertiary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {props.fileName} / {selectedItem.path}
            </span>
          </div>
          <div style={{ flex: '1 1 0', minHeight: 0 }}>
            <ArkmeSpreadsheetViewer
              workbook={innerState.workbook}
              fileName={selectedItem.name}
              mimeType=""
              sizeLabel={innerSize}
              standalone={props.standalone ?? false}
              onClose={props.onClose ?? goBack}
              onNotify={props.onNotify}
            />
          </div>
        </div>
      )
    }
    if (innerState?.kind === 'pdf') {
      return <ArkmePdfViewer {...innerShell} bytes={innerState.bytes} />
    }
    if (innerState?.kind === 'docx') {
      return <ArkmeDocxPptxViewer {...innerShell} document={innerState.doc} />
    }
    if (innerState?.kind === 'pptx') {
      return <ArkmeDocxPptxViewer {...innerShell} document={innerState.doc} />
    }
    if (innerState?.kind === 'text-code') {
      return <ArkmeCodeTextViewer {...innerShell} document={innerState.doc} />
    }
    if (innerState?.kind === 'markdown') {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minHeight: 0, background: arkmeTheme.menu, color: arkmeTheme.text }}>
          <RichViewerHeader props={innerShell} subtitle={`${innerSize} · Markdown`} />
          <div style={{ flex: '1 1 0', minHeight: 0, overflow: 'auto', padding: '16px 22px' }}>
            <MarkdownText text={innerState.text} {...markdownLabelProps} />
          </div>
        </div>
      )
    }
    if (innerState?.kind === 'image' || innerState?.kind === 'audio') {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minHeight: 0, background: arkmeTheme.menu, color: arkmeTheme.text }}>
          <RichViewerHeader props={innerShell} subtitle={`${innerSize} · ${innerState.kind === 'image' ? '图片' : '音频'}`} />
          <InnerBlobMedia bytes={innerState.bytes} mimeType={innerState.mimeType} kind={innerState.kind} alt={selectedItem.name} />
        </div>
      )
    }

    return (
      <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minHeight: 0, background: arkmeTheme.menu, color: arkmeTheme.text }}>
        <RichViewerHeader props={innerShell} subtitle={innerSize} />
        <div style={{ flex: '1 1 0', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, textAlign: 'center' }}>
          {innerLoading
            ? <span role="status" style={{ fontSize: 13, color: arkmeTheme.tertiary }}>{tr('正在解压并加载文件…')}</span>
            : <span role="alert" style={{ fontSize: 13, color: 'var(--dsw-alias-state-error-primary, #dc2626)' }}>{innerError || tr('无法预览此文件')}</span>}
        </div>
      </div>
    )
  }

  return (
    <div data-arkme-rich-viewer="zip" style={{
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
        subtitle={`${props.sizeLabel} · ${archive.fileCount} 个文件 · 解压约 ${formatBytes(archive.totalUncompressedBytes)}`}
        extraControls={(
          <input
            type="search"
            aria-label={tr('筛选压缩包内文件')}
            placeholder={tr('搜索包内文件名…')}
            value={filter}
            onChange={e => setFilter(e.target.value)}
            style={{
              width: 170,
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
        )}
      />

      {archive.truncated && (
        <div role="status" style={{
          padding: '6px 14px',
          fontSize: 12,
          background: 'rgba(245, 158, 11, 0.14)',
          color: '#b45309',
          borderBottom: '1px solid rgba(245, 158, 11, 0.25)',
          flexShrink: 0,
        }}>
          {tr('压缩包条目较多，仅展示前 {v0} 项（共 {v1} 项），完整解压请点击「本机打开」', { v0: archive.items.length, v1: archive.totalEntries })}
        </div>
      )}

      {archive.hasEncryptedEntries && (
        <div role="status" style={{
          padding: '6px 14px',
          fontSize: 12,
          background: 'rgba(57, 100, 254, 0.10)',
          color: arkmeTheme.tertiary,
          borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.16))',
          flexShrink: 0,
        }}>
          {tr('压缩包内包含已加密条目（带锁图标），加密文件需点击「本机打开」输入密码解压')}
        </div>
      )}

      <RichViewerStatusBanners statusMessage={props.statusMessage} errorMessage={props.errorMessage} />

      <div style={{ flex: '1 1 0', minHeight: 0, overflow: 'auto', padding: '8px 12px 16px' }}>
        {visibleItems.length === 0 ? (
          <div style={{ textAlign: 'center', color: arkmeTheme.tertiary, padding: '42px 0', fontSize: 13 }}>
            {filterLower === '' ? tr('压缩包为空') : tr('未找到匹配的文件')}
          </div>
        ) : (
          <div role="list" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {visibleItems.map(item => (
              <div
                key={item.path}
                role="listitem"
                onClick={() => { if (item.previewable) setSelectedItem(item) }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '8px 10px',
                  paddingLeft: 10 + Math.min(item.depth, 6) * 16,
                  borderRadius: 8,
                  cursor: item.previewable ? 'pointer' : 'default',
                  background: 'transparent',
                  borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.08))',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 auto' }}>
                  {item.isDirectory ? (
                    <span aria-hidden style={{ fontSize: 16, width: 20, textAlign: 'center', flex: 'none' }}>📁</span>
                  ) : (
                    <ArkmeFileIcon fileName={item.name} size={20} />
                  )}
                  <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                    <div style={{
                      fontSize: 13,
                      fontWeight: item.isDirectory ? 600 : 400,
                      color: arkmeTheme.text,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }} title={item.path}>
                      {item.name}
                    </div>
                    {item.parentDir !== '' && filterLower !== '' && (
                      <div style={{ fontSize: 11, color: arkmeTheme.tertiary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {item.parentDir}
                      </div>
                    )}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
                  {item.encrypted && (
                    <span style={{ fontSize: 11, color: '#b45309', padding: '1px 6px', borderRadius: 4, background: 'rgba(245,158,11,.14)' }}>
                      🔒 {tr('已加密')}
                    </span>
                  )}
                  {!item.isDirectory && (
                    <span style={{ fontSize: 11, color: arkmeTheme.tertiary, fontVariantNumeric: 'tabular-nums' }}>
                      {formatBytes(item.uncompressedSize)}
                    </span>
                  )}
                  {item.previewable && (
                    <button
                      type="button"
                      onClick={e => { e.stopPropagation(); setSelectedItem(item) }}
                      style={{ ...richToolbarButtonStyle, height: 24, lineHeight: '22px', fontSize: 11, padding: '0 8px' }}
                    >
                      {tr('预览')}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export default ArkmeZipViewer
