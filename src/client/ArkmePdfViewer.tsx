// PARITY_SPEC: docs/feature-parity/multi-format-inline-preview.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { useEffect, useState } from 'react'
import { arkmeTheme } from './arkme-theme.js'
import { tr } from './locale.js'
import { RichViewerHeader, RichViewerStatusBanners, type RichViewerShellProps } from './rich-viewer-chrome.js'

export interface ArkmePdfViewerProps extends RichViewerShellProps {
  bytes: Uint8Array
}

export function ArkmePdfViewer(props: ArkmePdfViewerProps) {
  const { bytes } = props
  const [blobUrl, setBlobUrl] = useState<string>()

  useEffect(() => {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof Blob === 'undefined') {
      setBlobUrl(undefined)
      return
    }
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const url = URL.createObjectURL(new Blob([copy], { type: 'application/pdf' }))
    setBlobUrl(url)
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [bytes])

  return (
    <div data-arkme-rich-viewer="pdf" style={{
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
        subtitle={`${props.sizeLabel} · PDF 文档`}
      />
      <RichViewerStatusBanners statusMessage={props.statusMessage} errorMessage={props.errorMessage} />
      <div style={{ flex: '1 1 0', minHeight: 0, position: 'relative', background: 'var(--dsw-alias-bg-layer-1, #1e2026)' }}>
        {blobUrl !== undefined ? (
          <iframe
            src={blobUrl}
            title={props.fileName}
            style={{ width: '100%', height: '100%', border: 0, display: 'block', background: '#fff' }}
          />
        ) : (
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            height: '100%',
            gap: 10,
            padding: 24,
            color: arkmeTheme.tertiary,
            fontSize: 13,
          }}>
            <span>{tr('当前环境暂不支持内嵌 PDF 渲染，请使用「本机打开」或「另存为」查看')}</span>
          </div>
        )}
      </div>
    </div>
  )
}

export default ArkmePdfViewer
