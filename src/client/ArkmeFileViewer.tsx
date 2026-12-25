// PARITY_SPEC: docs/feature-parity/spreadsheet-inline-preview.md | docs/feature-parity/multi-format-inline-preview.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { ArkmeMediaAccessContext, useArkmeMediaUrl } from './media-access.js'
import { renderAdmittedMediaImage } from './admitted-media-image.js'
import { arkmeAuthStore } from './auth-store.js'
import { AttachmentPreviewSurface } from './attachment-preview-window.js'
import { tr, useArkmeLocale } from './locale.js'
import { lazy, Suspense, useContext, useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives'
import { ArkmeFileIcon } from './ArkmeFileIcon.js'
import { ArkmeSpreadsheetViewer } from './ArkmeSpreadsheetViewer.js'
import type { ArkmeContentBlock } from '../types.js'
import { arkmeBrowserVisualKind, arkmeCanInlineLocalFile, arkmeMediaKind, type ArkmeFileReception } from '../file-transfer-contract.js'
import { createArkmeSdk } from '../sdk/index.js'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeVideoClipboardBridge, copyArkmeVideo } from './video-clipboard.js'
import {
  canInlineSpreadsheetFile,
  classifySpreadsheetFile,
  SPREADSHEET_AUTO_DOWNLOAD_MAX_BYTES,
  SPREADSHEET_MAX_INPUT_BYTES,
} from './spreadsheet-parser.js'
import {
  canInlineRichPreviewFile,
  classifyRichPreviewFile,
  richPreviewUnsupportedHint,
  shouldAutoDownloadRichPreview,
} from './rich-file-preview.js'
import {
  arkmeClipboardImageBlob,
  useArkmeFileActionNotice,
  useArkmeFileDownload,
  useArkmeImageCopy,
  useArkmeNativeFileOpen,
  type ArkmeFileActionNotice,
  type ArkmeFileActionNoticeHandler,
  type ArkmeFileActionNoticeKind,
  type ImageCopySources,
} from './use-file-save-and-copy.js'
import { MARKDOWN_PREVIEW_MAX_BYTES, useInlineDocumentLoader } from './use-inline-document-loader.js'

export {
  arkmeClipboardImageBlob,
  useArkmeFileActionNotice,
  type ArkmeFileActionNotice,
  type ArkmeFileActionNoticeHandler,
  type ArkmeFileActionNoticeKind,
}

const LazyArkmePdfViewer = lazy(() => import('./ArkmePdfViewer.js'))
const LazyArkmeCodeTextViewer = lazy(() => import('./ArkmeCodeTextViewer.js'))
const LazyArkmeDocxPptxViewer = lazy(() => import('./ArkmeDocxPptxViewer.js'))
const LazyArkmeZipViewer = lazy(() => import('./ArkmeZipViewer.js'))

function SafeSvgPreview({ bytes, alt, style }: { bytes: Uint8Array; alt: string; style: CSSProperties }) {
  const [blobUrl, setBlobUrl] = useState<string>()
  useEffect(() => {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof Blob === 'undefined') {
      setBlobUrl(undefined)
      return
    }
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const objectUrl = URL.createObjectURL(new Blob([copy], { type: 'image/svg+xml' }))
    setBlobUrl(objectUrl)
    return () => { URL.revokeObjectURL(objectUrl) }
  }, [bytes])
  if (!blobUrl) return null
  return <img src={blobUrl} alt={alt} data-arkme-rich-viewer="svg" style={style} />
}

const sdk = createArkmeSdk()
const markdownLabels = { code: { copyLabel: '复制', copiedLabel: '复制成功' }, footnotes: '脚注' }
// Newer hosts require labels; older hosts read codeLabels instead.
const markdownLabelProps = { labels: markdownLabels, codeLabels: markdownLabels.code }
const receptionListeners = new Map<string, Set<(value: ArkmeFileReception) => void>>()
function publishReception(identity: string, value: ArkmeFileReception) {
  for (const listener of receptionListeners.get(identity) ?? []) listener(value)
}

/** Join the mounted original receiver; this waiter never owns a second poll or download. */
function waitForOriginal(identity: string, receive: () => void, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const listeners = receptionListeners.get(identity) ?? new Set<(value: ArkmeFileReception) => void>()
    const finish = (fileRef?: string, error?: unknown) => {
      clearTimeout(timer); signal.removeEventListener('abort', abort); listeners.delete(update)
      if (listeners.size === 0) receptionListeners.delete(identity)
      if (fileRef !== undefined) resolve(fileRef)
      else reject(error)
    }
    const abort = () => { finish(undefined, signal.reason) }
    const update = (value: ArkmeFileReception) => {
      if (value.state === 'ready' && value.file) finish(value.file.fileRef)
      else if (value.state === 'failed') finish(undefined, new Error(value.error ?? '原视频接收失败'))
    }
    // Same explicit-action deadline as Save As; the shared receiver retains its own lifetime.
    const timer = setTimeout(() => { finish(undefined, new Error('原视频接收超时')) }, 120_000)
    listeners.add(update); receptionListeners.set(identity, listeners)
    signal.addEventListener('abort', abort, { once: true })
    try { receive() } catch (error) { finish(undefined, error) }
  })
}

export const arkmeLocalFileUrl = (ref: string, download = false): string => sdk.localFileUrl(ref, download)
export function arkmeFileSize(size: number): string {
  return size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : size >= 1024 ? `${(size / 1024).toFixed(1)} KB` : `${size} B`
}

function canPreviewMarkdownFile(block: ArkmeContentBlock): boolean {
  return /\.(md|markdown)$/i.test(block.fileName) && block.size <= MARKDOWN_PREVIEW_MAX_BYTES
}

export function arkmeCanPreviewFile(block: ArkmeContentBlock): boolean {
  return canPreviewMarkdownFile(block)
    || canInlineSpreadsheetFile(block.fileName, block.mimeType, block.size)
    || canInlineRichPreviewFile(block.fileName, block.mimeType, block.size)
    || arkmeCanInlineLocalFile(block.mimeType, block.fileName)
}

export function useArkmeOriginal(block: ArkmeContentBlock | undefined, autoReceive = false, refreshKey?: unknown) {
  const identity = block?.localFileRef ?? block?.originalRef ?? block?.mediaRef
  const [snapshot, setSnapshot] = useState<{ identity: string; value: ArkmeFileReception }>()
  const reception: ArkmeFileReception = identity !== undefined && snapshot?.identity === identity ? snapshot.value : { state: 'missing', receivedBytes: 0, totalBytes: block?.size ?? 0 }
  const [requested, setRequested] = useState<{ identity: string }>()
  useEffect(() => {
    if (identity === undefined || block?.localFileRef !== undefined) return
    let active = true
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    setSnapshot({ identity, value: { state: 'missing', receivedBytes: 0, totalBytes: block?.size ?? 0 } })
    if (block?.originalRef === undefined) return
    const listeners = receptionListeners.get(identity) ?? new Set<(value: ArkmeFileReception) => void>()
    const update = (value: ArkmeFileReception) => { if (active) setSnapshot({ identity, value }) }
    listeners.add(update); receptionListeners.set(identity, listeners)
    const poll = async (start: boolean) => {
      try {
        const value = await sdk.receiveFile(block.originalRef!, start, controller.signal)
        if (!active) return
        publishReception(identity, value)
        if (value.state === 'receiving') timer = setTimeout(() => { void poll(false) }, 250)
      } catch (error) {
        if (active && !controller.signal.aborted) publishReception(identity, { state: 'failed', receivedBytes: 0, totalBytes: block?.size ?? 0, error: error instanceof Error ? error.message : '文件接收失败' })
      }
    }
    void poll(autoReceive || requested?.identity === identity)
    return () => {
      active = false; controller.abort(); if (timer !== undefined) clearTimeout(timer)
      listeners.delete(update); if (listeners.size === 0) receptionListeners.delete(identity)
    }
  }, [identity, block?.originalRef, block?.localFileRef, block?.size, autoReceive, requested, refreshKey])
  const localRef = block?.localFileRef ?? reception.file?.fileRef
  return {
    reception,
    localRef,
    receive: () => {
      if (identity === undefined) return
      setSnapshot({ identity, value: { state: 'missing', receivedBytes: 0, totalBytes: block?.size ?? 0 } })
      setRequested({ identity })
    },
  }
}

const filePanelActionStyle: CSSProperties = { flex: '1 1 auto', padding: '10px 16px', border: 0, borderRadius: 999, background: 'var(--dsw-alias-interactive-bg-hover)', color: 'var(--dsw-alias-label-primary)', fontSize: 14, whiteSpace: 'nowrap', cursor: 'pointer' }
const primaryActionStyle: CSSProperties = { padding: '10px 24px', border: 0, borderRadius: 8, background: 'var(--dsw-alias-state-business-primary, #3964fe)', color: 'white', fontSize: 14, cursor: 'pointer' }
const fileActionEnabledBackground = 'rgba(20,22,24,.38)'
const fileActionDisabledBackground = 'rgba(20,22,24,.20)'
const fileActionEnabledColor = 'rgba(255,255,255,.90)'
const fileActionDisabledColor = 'rgba(255,255,255,.28)'
const fileActionGroupStyle: CSSProperties = { display: 'flex', flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 12, fontSize: 12 }
const fileActionButtonStyle: CSSProperties = { width: 30, height: 30, flex: 'none', display: 'grid', placeItems: 'center', border: 0, padding: 0, borderRadius: '50%', background: fileActionEnabledBackground, color: fileActionEnabledColor, cursor: 'pointer' }
const fileActionWideGapStyle: CSSProperties = { width: 24, flex: 'none' }
const fileActionToastBubbleStyle: CSSProperties = { maxWidth: 'calc(100% - 40px)', boxSizing: 'border-box', padding: '15px 20px', borderRadius: 5, background: '#fff', color: '#000', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 15, lineHeight: '21px', fontWeight: 400, pointerEvents: 'none' }

function fileActionStateStyle(disabled: boolean, busy = false): CSSProperties {
  return {
    ...fileActionButtonStyle,
    background: disabled ? fileActionDisabledBackground : fileActionEnabledBackground,
    color: disabled ? fileActionDisabledColor : fileActionEnabledColor,
    cursor: busy ? 'progress' : disabled ? 'default' : 'pointer',
  }
}

export function ArkmeFileActionToast({ notice, style }: { notice: ArkmeFileActionNotice | undefined; style?: CSSProperties | undefined }) {
  const standalone = useContext(AttachmentPreviewSurface) !== undefined
  if (notice === undefined) return null
  return <div style={{ display: 'flex', justifyContent: 'center', pointerEvents: 'none', ...style }}>
    <span role="status" aria-live="polite" data-arkme-file-action-toast={notice.kind} style={{
      ...fileActionToastBubbleStyle,
      ...(standalone ? { background: 'rgba(0, 0, 0, 0.75)', color: '#fff' } : {}),
    }}>{notice.message}</span>
  </div>
}

function fileActionNoun(block: Pick<ArkmeContentBlock, 'kind'>): string {
  if (block.kind === 'image') return '图片'
  if (block.kind === 'video') return '视频'
  return '文件'
}

function FileReceptionProgress({ reception, fileName, noun = '文件' }: { reception: ArkmeFileReception; fileName: string; noun?: string }) {
  const percent = reception.totalBytes > 0 ? Math.max(0, Math.min(100, Math.round(reception.receivedBytes / reception.totalBytes * 100))) : undefined
  return <div style={{ width: 220, maxWidth: '100%', margin: '8px 0' }}>
    <div role="status" style={{ color: 'var(--dsw-alias-label-tertiary, #9097a1)', fontSize: 12, fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>
      {percent === undefined ? tr("正在接收{v0}", { v0: noun }) : tr("正在接收{v0} {v1}%", { v0: noun, v1: percent })}
    </div>
    <div role="progressbar" aria-label={tr("接收 {v0}", { v0: fileName })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
      style={{ position: 'relative', height: 4, borderRadius: 999, overflow: 'hidden', marginTop: 8 }}>
      <div style={{ position: 'absolute', inset: 0, background: 'var(--dsw-alias-state-business-primary, #3964fe)', opacity: .16 }} />
      {percent !== undefined && <div style={{ position: 'relative', height: '100%', width: `${percent}%`, borderRadius: 'inherit', background: 'var(--dsw-alias-state-business-primary, #3964fe)', transition: 'width 180ms ease-out' }} />}
    </div>
  </div>
}

function FileDownloadAction({ block, original, download, showStatus = true, hideAfterSave = true }: {
  block: ArkmeContentBlock; original: ReturnType<typeof useArkmeOriginal>; download: ReturnType<typeof useArkmeFileDownload>; showStatus?: boolean; hideAfterSave?: boolean
}) {
  const mediaUrl = useArkmeMediaUrl()
  const { reception, localRef } = original
  const { notice, saving, saved, save } = download
  const noun = fileActionNoun(block)
  const unavailable = mediaUrl(block) === undefined && localRef === undefined && block.originalRef === undefined
  const disabled = saving || unavailable
  return <>
    {(!saved || !hideAfterSave) && <button type="button" aria-label={tr("下载{v0}", { v0: noun })} title={tr("下载{v0}", { v0: noun })} disabled={disabled} onClick={() => { void save() }}
      style={fileActionStateStyle(unavailable, saving)}>
      <ImageDownloadIcon />
    </button>}
    {showStatus && saving && <span role="status">{reception.state === 'receiving' ? tr("正在接收{v0}", { v0: noun }) : '正在下载...'}</span>}
    {showStatus && reception.error && <span role="alert">{reception.error}</span>}
    {showStatus && notice && <span role="status">{notice}</span>}
  </>
}

function ImageCopyIcon() {
  return <svg width="30" height="30" viewBox="0 0 30 30" fill="none" aria-hidden>
    <path d="M17.001 7.73273C17.6906 7.73273 18.3519 8.00665 18.8395 8.49425C19.3271 8.98184 19.601 9.64316 19.601 10.3327V10.3994H19.6677C20.343 10.3994 20.9917 10.6621 21.4767 11.1319C21.9617 11.6017 22.2449 12.2418 22.2664 12.9167L22.2677 12.9994V19.6661C22.2677 20.3413 22.005 20.9901 21.5352 21.4751C21.0654 21.9601 20.4253 22.2433 19.7504 22.2647L19.6677 22.2661H13.001C12.3258 22.2661 11.677 22.0033 11.192 21.5335C10.707 21.0637 10.4238 20.4236 10.4024 19.7487L10.401 19.6661V19.5994H10.3344C9.65913 19.5994 9.01037 19.3367 8.52537 18.8669C8.04037 18.397 7.75718 17.757 7.73571 17.0821L7.73438 16.9994V10.3327C7.73438 9.64316 8.0083 8.98184 8.4959 8.49425C8.98349 8.00665 9.64481 7.73273 10.3344 7.73273H17.001ZM19.601 16.9994C19.601 17.689 19.3271 18.3503 18.8395 18.8379C18.3519 19.3255 17.6906 19.5994 17.001 19.5994H11.601V19.6661C11.601 20.0253 11.7391 20.3707 11.9866 20.631C12.2342 20.8913 12.5723 21.0464 12.931 21.0644L13.001 21.0661H19.6677C20.0269 21.0661 20.3724 20.928 20.6326 20.6805C20.8929 20.4329 21.0481 20.0948 21.066 19.7361L21.0677 19.6661V12.9994C21.0677 12.6402 20.9297 12.2947 20.6821 12.0345C20.4346 11.7742 20.0965 11.619 19.7377 11.6011L19.6677 11.5994H19.601V16.9994ZM17.001 8.93273H10.3344C9.96307 8.93273 9.60698 9.08023 9.34443 9.34278C9.08187 9.60533 8.93437 9.96142 8.93437 10.3327V16.9994C8.93437 17.1832 8.97059 17.3653 9.04094 17.5352C9.1113 17.705 9.21442 17.8593 9.34443 17.9893C9.47443 18.1193 9.62876 18.2225 9.79862 18.2928C9.96847 18.3632 10.1505 18.3994 10.3344 18.3994H17.001C17.1849 18.3994 17.3669 18.3632 17.5368 18.2928C17.7067 18.2225 17.861 18.1193 17.991 17.9893C18.121 17.8593 18.2241 17.705 18.2945 17.5352C18.3648 17.3653 18.401 17.1832 18.401 16.9994V10.3327C18.401 10.1489 18.3648 9.96683 18.2945 9.79697C18.2241 9.62711 18.121 9.47278 17.991 9.34278C17.861 9.21277 17.7067 9.10965 17.5368 9.0393C17.3669 8.96894 17.1849 8.93273 17.001 8.93273Z" fill="currentColor" />
    <rect width="30" height="30" rx="15" fill="currentColor" fillOpacity=".04" />
  </svg>
}

function ImageDownloadIcon() {
  return <svg width="30" height="30" viewBox="0 0 31 30" fill="none" aria-hidden>
    <path d="M8.90625 17V19C8.90625 20.1046 9.80168 21 10.9063 21H20.9063C22.0108 21 22.9062 20.1046 22.9062 19V17" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M15.9102 8V17.5M15.9102 17.5L12.9102 14.5M15.9102 17.5L18.9102 14.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

function ImageNavigationIcon({ direction }: { direction: 'left' | 'right' }) {
  return <svg width="10" height="10" viewBox="0 0 11 18" fill="none" aria-hidden>
    {direction === 'left'
      ? <path d="M9.35714 1.14258L1.5 8.99972L9.35714 16.8569" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      : <path d="M1.64286 1.14258L9.5 8.99972L1.64286 16.8569" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />}
  </svg>
}

function ImageCopyAction({ block, sources, onNotice }: { block: ArkmeContentBlock; sources: ImageCopySources; onNotice?: ArkmeFileActionNoticeHandler | undefined }) {
  useArkmeLocale()
  const { copying, copy } = useArkmeImageCopy(block, sources, onNotice)
  if (block.kind !== 'image') return null
  const unavailable = sources.localOriginalRef === undefined && sources.remoteOriginalRef === undefined && sources.previewUrl === undefined
  return (
    <button type="button" aria-label={tr("复制图片")} title={tr("复制图片")} disabled={copying || unavailable} onClick={() => { void copy() }}
      style={fileActionStateStyle(unavailable, copying)}>
      <ImageCopyIcon />
    </button>
  )
}

function VideoCopyAction({ block, original, onNotice }: { block: ArkmeContentBlock; original: ReturnType<typeof useArkmeOriginal>; onNotice?: ArkmeFileActionNoticeHandler | undefined }) {
  useArkmeLocale()
  const access = useContext(ArkmeMediaAccessContext)
  const bridge = arkmeVideoClipboardBridge()
  const teamRef = block.mediaRef.startsWith('team-app-media.') ? block.mediaRef : undefined
  // Team presentation has no ordinary originalRef. Reuse the same receiver only for this action.
  const teamOriginal = useArkmeOriginal(block.kind === 'video' && teamRef !== undefined && bridge !== undefined
    ? { ...block, originalRef: teamRef } : undefined)
  const receiver = teamRef === undefined ? original : teamOriginal
  const localRef = block.localFileRef ?? receiver.localRef
  const mediaRef = teamRef ?? block.originalRef
  const [copying, setCopying] = useState(false)
  const active = useRef<AbortController>()
  useEffect(() => {
    setCopying(false)
    return () => { active.current?.abort(); active.current = undefined }
  }, [block.localFileRef, block.originalRef, block.mediaRef, access?.readScopeKey])
  if (block.kind !== 'video') return null
  const unavailable = bridge === undefined || (localRef === undefined && mediaRef === undefined)
  const copy = async () => {
    if (active.current || unavailable) return
    const auth = arkmeAuthStore.getSnapshot().auth
    if (auth?.status !== 'authenticated') { onNotice?.({ message: '复制失败', kind: 'error' }); return }
    const controller = new AbortController()
    active.current = controller; setCopying(true)
    onNotice?.({ message: '复制中...', kind: 'progress' })
    const stopAuth = arkmeAuthStore.subscribe(() => {
      const next = arkmeAuthStore.getSnapshot().auth
      if (next?.status !== auth.status || next.userId !== auth.userId || next.environment !== auth.environment) controller.abort()
    })
    controller.signal.addEventListener('abort', stopAuth, { once: true })
    try {
      await copyArkmeVideo(bridge, `${auth.environment}:${auth.userId}`, async () => ({
        fileRef: localRef ?? await waitForOriginal(mediaRef!, receiver.receive, controller.signal),
        ...(mediaRef === undefined ? {} : { mediaRef }),
      }), controller.signal)
      onNotice?.({ message: '已复制', kind: 'success' })
    } catch {
      if (!controller.signal.aborted) onNotice?.({ message: '复制失败', kind: 'error' })
      else if (active.current === controller) onNotice?.({ message: '复制已取消', kind: 'error' })
    } finally {
      controller.signal.removeEventListener('abort', stopAuth)
      stopAuth()
      if (active.current === controller) { active.current = undefined; setCopying(false) }
    }
  }
  return <button type="button" aria-label={tr("复制视频")} title={bridge === undefined ? tr("当前客户端不支持复制视频") : tr("复制视频")} disabled={copying || unavailable}
    onClick={() => { void copy() }} style={fileActionStateStyle(unavailable, copying)}><ImageCopyIcon /></button>
}

export function ArkmeFileActionNavButton({ label, direction, disabled, onClick }: { label: string; direction: 'left' | 'right'; disabled: boolean; onClick: () => void }) {
  return <button type="button" aria-label={label} disabled={disabled} onClick={onClick}
    style={fileActionStateStyle(disabled)}>
    <ImageNavigationIcon direction={direction} />
  </button>
}

export function ArkmeFileActions({ block, original, copySourceUrl, copyImage, onImageCopyNotice, onDownloadNotice, showDownloadStatus = true, hideDownloadAfterSave = true, style }: { block: ArkmeContentBlock; original: ReturnType<typeof useArkmeOriginal>; copySourceUrl?: string | undefined; copyImage?: (() => HTMLImageElement | null) | undefined; onImageCopyNotice?: ArkmeFileActionNoticeHandler | undefined; onDownloadNotice?: ArkmeFileActionNoticeHandler | undefined; showDownloadStatus?: boolean; hideDownloadAfterSave?: boolean; style?: CSSProperties | undefined }) {
  useArkmeLocale()
  const download = useArkmeFileDownload(block, original, onDownloadNotice, publishReception)
  const sources: ImageCopySources = {
    localOriginalRef: original.localRef ?? block.localFileRef,
    remoteOriginalRef: block.originalRef,
    previewUrl: copySourceUrl ?? (block.mediaRef === '' || block.mediaRef === block.localFileRef ? undefined : `/arkme-self/api/media?ref=${encodeURIComponent(block.mediaRef)}`),
    image: copyImage,
  }
  return <div style={{ ...fileActionGroupStyle, ...style }}>
    <ImageCopyAction block={block} sources={sources} onNotice={onImageCopyNotice} />
    <VideoCopyAction block={block} original={original} onNotice={onImageCopyNotice} />
    <FileDownloadAction block={block} original={original} download={download} showStatus={showDownloadStatus} hideAfterSave={hideDownloadAfterSave} />
  </div>
}

export interface ArkmePreviewNavigation { previous?: () => void; next?: () => void }

export function ArkmeFileViewer({ block, onClose, blocks = [block], onSelect, openLocalFile = false, forceDownload = false, navigation }: {
  navigation?: ArkmePreviewNavigation | undefined
  block: ArkmeContentBlock; onClose: () => void; blocks?: ArkmeContentBlock[]; onSelect?: (block: ArkmeContentBlock) => void; openLocalFile?: boolean; forceDownload?: boolean
}) {
  const mediaUrl = useArkmeMediaUrl()
  const previewDocument = useContext(AttachmentPreviewSurface)
  const standalone = previewDocument !== undefined
  const document = previewDocument ?? globalThis.document
  useArkmeLocale()
  const spreadsheetKind = classifySpreadsheetFile(block.fileName, block.mimeType)
  const inlineSpreadsheet = !forceDownload && canInlineSpreadsheetFile(block.fileName, block.mimeType, block.size)
  const autoDownloadSpreadsheet = inlineSpreadsheet && block.size <= SPREADSHEET_AUTO_DOWNLOAD_MAX_BYTES
  const richKind = classifyRichPreviewFile(block.fileName, block.mimeType)
  const inlineRich = !forceDownload && !inlineSpreadsheet && canInlineRichPreviewFile(block.fileName, block.mimeType, block.size)
  const autoDownloadRich = inlineRich && shouldAutoDownloadRichPreview(block.fileName, block.mimeType, block.size)
  const autoDownloadInlineDoc = autoDownloadSpreadsheet || autoDownloadRich
  const richUnsupportedNotice = richPreviewUnsupportedHint(block.fileName, block.mimeType, block.size)
  const original = useArkmeOriginal(block, block.kind === 'image' || autoDownloadInlineDoc)
  const nativeOpen = useArkmeNativeFileOpen(block, original, onClose)
  const { notice: actionNotice, showNotice: showActionNotice, clearNotice: clearActionNotice } = useArkmeFileActionNotice(standalone ? 2000 : 800)
  const download = useArkmeFileDownload(block, original, standalone ? showActionNotice : undefined, publishReception)
  const panel = useRef<HTMLDivElement>(null)
  const previewImage = useRef<HTMLImageElement>(null)
  const [openRequested, setOpenRequested] = useState(openLocalFile || autoDownloadInlineDoc ? 1 : 0)
  const [largeFileConfirmed, setLargeFileConfirmed] = useState(false)
  const fileIdentity = block.fileAssetUid ?? block.localFileRef ?? block.originalRef ?? block.mediaRef
  const url = mediaUrl(block) ?? (original.localRef === undefined ? undefined : arkmeLocalFileUrl(original.localRef))
  const markdownFile = canPreviewMarkdownFile(block)
  const visualKind = arkmeBrowserVisualKind(block.mimeType, block.fileName)
  const inlineAudio = (block.mimeType.trim().toLowerCase().startsWith('audio/') || arkmeMediaKind(block.mimeType, block.fileName) === 'audio') && arkmeCanInlineLocalFile(block.mimeType, block.fileName)
  const browserPreview = !forceDownload && arkmeCanPreviewFile(block)
  const receptionNoun = forceDownload && (block.kind === 'image' || block.kind === 'video')
    ? block.kind === 'image' ? '图片' : '视频'
    : '文件'
  const largeInlineNeedsConfirm = ((inlineSpreadsheet && !autoDownloadSpreadsheet) || (inlineRich && !autoDownloadRich)) && original.localRef === undefined && !largeFileConfirmed
  const showContent = url !== undefined && browserPreview && !largeInlineNeedsConfirm && (openRequested > 0 || block.kind === 'image' || block.kind === 'video')
  const {
    text,
    error,
    setError,
    spreadsheet,
    spreadsheetError,
    setSpreadsheetError,
    richPreview,
    richError,
    setRichError,
  } = useInlineDocumentLoader({
    fileIdentity,
    url,
    markdownFile,
    inlineSpreadsheet,
    inlineRich,
    richKind,
    showContent,
    openRequested,
    fileName: block.fileName,
    mimeType: block.mimeType,
  })
  const showSpreadsheetViewer = showContent && inlineSpreadsheet && spreadsheet !== undefined
  const showFullChromeRichViewer = showContent && inlineRich && richPreview !== undefined && richPreview.kind !== 'svg'
  const showFullChromeViewer = showSpreadsheetViewer || showFullChromeRichViewer
  const systemFile = !browserPreview
  const filePanel = block.kind === 'file'
  const receiving = original.reception.state === 'receiving' && original.localRef === undefined
  const openBusy = receiving || (systemFile && nativeOpen.opening)
  const unavailable = url === undefined && original.localRef === undefined && block.originalRef === undefined
  // A contextual download URL is not a native file handle or reception grant.
  const openUnavailable = unavailable || (systemFile && original.localRef === undefined && block.originalRef === undefined)
  const nativeOpenUnavailable = original.localRef === undefined && block.originalRef === undefined
  const index = Math.max(0, blocks.findIndex(value => value.mediaRef === block.mediaRef))
  const previousDisabled = navigation === undefined ? onSelect === undefined || index <= 0 : navigation.previous === undefined
  const nextDisabled = navigation === undefined ? onSelect === undefined || index >= blocks.length - 1 : navigation.next === undefined
  useEffect(() => {
    setOpenRequested(openLocalFile || autoDownloadInlineDoc ? 1 : 0)
    setLargeFileConfirmed(false)
  }, [fileIdentity, openLocalFile, autoDownloadInlineDoc])
  useEffect(() => { clearActionNotice() }, [block.mediaRef, mediaUrl(block), clearActionNotice])
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const surface = panel.current
    surface?.focus()
    return () => {
      if (standalone) for (const media of surface?.querySelectorAll<HTMLMediaElement>('video,audio') ?? []) { media.pause(); media.removeAttribute('src'); media.load() }
      previous?.focus()
    }
  }, [])
  const preview = () => {
    if ((inlineSpreadsheet && !autoDownloadSpreadsheet) || (inlineRich && !autoDownloadRich)) setLargeFileConfirmed(true)
    setOpenRequested(value => browserPreview ? value + 1 : 0)
    setError('')
    setSpreadsheetError('')
    setRichError('')
    if (original.localRef === undefined) original.receive()
  }
  const contentMaxHeight = filePanel ? 'calc(65vh - 56px)' : '65vh'
  const fillTextWindow = standalone && showContent && markdownFile
  const fillRichWindow = showFullChromeViewer
  const fillWindow = fillTextWindow || (standalone && fillRichWindow)
  const textWindowPanelStyle: CSSProperties = fillWindow ? {
    width: '100%', height: '100%', maxHeight: 'none', minWidth: 0, minHeight: 0,
    boxSizing: 'border-box', padding: 0, borderRadius: 0,
    display: 'flex', flexDirection: 'column',
  } : fillRichWindow ? {
    width: 'min(1120px, 94vw)', height: '86vh', maxHeight: '86vh', minWidth: 0, minHeight: 0,
    boxSizing: 'border-box', padding: 0, overflow: 'hidden',
    display: 'flex', flexDirection: 'column',
  } : {}
  const mediaStyle = { width: '100%', maxHeight: contentMaxHeight, objectFit: 'contain' as const }
  const richShellProps = {
    fileName: block.fileName,
    mimeType: block.mimeType,
    sizeLabel: arkmeFileSize(block.size),
    standalone,
    onClose,
    onOpenNative: nativeOpen.open,
    openNativeDisabled: openBusy || nativeOpenUnavailable,
    openNativeBusy: nativeOpen.opening,
    onSave: () => { void download.save() },
    saveDisabled: unavailable,
    saveBusy: download.saving,
    onOpenFolder: nativeOpen.openFolder,
    openFolderDisabled: nativeOpen.opening || original.localRef === undefined,
    statusMessage: download.notice && (!standalone || download.notice !== '保存成功') ? download.notice : undefined,
    errorMessage: nativeOpen.error || undefined,
    onNotify: (message: string, kind: 'success' | 'error') => showActionNotice({ message, kind }),
  }
  const lazyFallback = (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 10, padding: 24, color: arkmeTheme.tertiary, fontSize: 13 }}>
      <span role="status">{tr('正在加载预览组件…')}</span>
    </div>
  )
  return createPortal(<div style={{ position: 'fixed', inset: 0, zIndex: 11000, background: standalone ? arkmeTheme.menu : 'rgba(0,0,0,.72)', display: 'grid', placeItems: fillWindow ? 'stretch' : 'center', gridTemplateRows: fillWindow ? 'minmax(0, 1fr)' : undefined, gridTemplateColumns: fillWindow ? 'minmax(0, 1fr)' : undefined, padding: standalone && fillRichWindow ? 0 : 24 }} onMouseDown={event => { if (!standalone && event.target === event.currentTarget) onClose() }}>
    <div ref={panel} tabIndex={-1} role="dialog" aria-modal={standalone ? undefined : true} aria-label={tr("文件预览 {v0}", { v0: block.fileName })} style={{ outline: standalone ? 'none' : undefined, position: 'relative', width: showContent ? 'min(860px, 90vw)' : 'min(420px, 90vw)', maxHeight: '80vh', borderRadius: 16, padding: showContent ? '56px 20px 20px' : '48px 40px 32px', color: arkmeTheme.text, background: arkmeTheme.menu, ...textWindowPanelStyle }} onKeyDown={event => {
      if (event.key === 'Escape') {
        const target = event.target as HTMLInputElement | null
        if (target?.tagName === 'INPUT' && target.value) return
        event.stopPropagation(); onClose()
      }
      if (event.key === 'Tab') {
        const focusable = panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],input:not(:disabled),video[controls],audio[controls]')
        const first = focusable?.[0]; const last = focusable?.[focusable.length - 1]
        if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }
    }}>
      {!standalone && !showFullChromeViewer && <button type="button" aria-label={tr("关闭文件预览")} onClick={onClose} style={{ position: 'absolute', right: 12, top: 12, width: 32, height: 32, padding: 0, display: 'grid', placeItems: 'center', border: 0, borderRadius: 8, background: 'transparent', color: 'var(--dsw-alias-label-secondary, #646b76)', cursor: 'pointer' }}><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg></button>}
      {!showContent ? <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 16 }}>
        <ArkmeFileIcon fileName={block.fileName} mimeType={block.mimeType} size={64} />
        <div style={{ fontSize: 16, overflowWrap: 'anywhere' }}>{block.fileName}</div>
        <div style={{ fontSize: 14, color: 'var(--dsw-alias-label-tertiary, #9097a1)' }}>{tr("文件大小：")}{arkmeFileSize(block.size)}</div>
        {spreadsheetKind === 'legacy-xls' && <p role="status" style={{ margin: 0, fontSize: 13, color: 'var(--dsw-alias-label-tertiary, #9097a1)' }}>{tr('旧版 .xls 格式暂不支持客户端内嵌预览，请点击「打开」使用本机应用查看或「另存为」')}</p>}
        {(spreadsheetKind === 'xlsx' || spreadsheetKind === 'csv') && block.size > SPREADSHEET_MAX_INPUT_BYTES && <p role="status" style={{ margin: 0, fontSize: 13, color: 'var(--dsw-alias-label-tertiary, #9097a1)' }}>{tr('表格超过 30 MB 安全预览上限，请点击「打开」使用本机应用查看或「另存为」')}</p>}
        {richUnsupportedNotice !== undefined && <p role="status" style={{ margin: 0, fontSize: 13, color: 'var(--dsw-alias-label-tertiary, #9097a1)' }}>{tr(richUnsupportedNotice)}</p>}
        {((inlineSpreadsheet && !autoDownloadSpreadsheet) || (inlineRich && !autoDownloadRich)) && original.localRef === undefined && original.reception.state !== 'receiving' && <p role="status" style={{ margin: 0, fontSize: 13, color: 'var(--dsw-alias-label-tertiary, #9097a1)' }}>{inlineSpreadsheet ? tr('表格体积较大，点击「打开」开始下载并预览') : tr('文件体积较大，点击「打开」开始下载并预览')}</p>}
        {original.reception.state === 'receiving' && original.localRef === undefined
          ? <FileReceptionProgress reception={original.reception} fileName={block.fileName} noun={receptionNoun} />
          : !filePanel && <button type="button" onClick={systemFile ? nativeOpen.open : preview} disabled={nativeOpen.opening || openUnavailable} style={{ ...primaryActionStyle, cursor: nativeOpen.opening ? 'progress' : 'pointer' }}>
            {systemFile
              ? nativeOpen.opening ? tr("正在打开…") : original.localRef === undefined ? '接收文件' : tr("打开")
              : original.localRef === undefined ? tr("接收{v0}", { v0: receptionNoun }) : tr("预览")}
          </button>}
        {original.reception.error && <p role="alert">{original.reception.error}</p>}
        {nativeOpen.error && <p role="alert">{nativeOpen.error}</p>}
      </div>
        : visualKind === 'image' ? renderAdmittedMediaImage({ ref: previewImage, src: url, alt: block.fileName, style: mediaStyle, eagerVisibility: true, admissionLane: 'preview' })
          : visualKind === 'video' ? <video src={url} controls style={mediaStyle} />
            : inlineAudio ? <audio src={url} controls />
              : inlineSpreadsheet ? (
                spreadsheet !== undefined
                  ? <ArkmeSpreadsheetViewer
                      workbook={spreadsheet}
                      {...richShellProps}
                    />
                  : spreadsheetError !== ''
                    ? <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 14, padding: '16px 0' }}>
                        <ArkmeFileIcon fileName={block.fileName} mimeType={block.mimeType} size={56} />
                        <div style={{ fontSize: 15, fontWeight: 600, overflowWrap: 'anywhere' }}>{block.fileName}</div>
                        <p role="alert" style={{ margin: 0, fontSize: 13 }}>{spreadsheetError}</p>
                        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
                          <button type="button" onClick={preview} style={filePanelActionStyle}>{tr('重试预览')}</button>
                          {!nativeOpenUnavailable && <button type="button" onClick={nativeOpen.open} disabled={nativeOpen.opening} style={primaryActionStyle}>{nativeOpen.opening ? tr('正在打开…') : tr('本机打开')}</button>}
                        </div>
                      </div>
                    : <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 12, padding: '24px 0' }}>
                        <ArkmeFileIcon fileName={block.fileName} mimeType={block.mimeType} size={48} />
                        <div style={{ fontSize: 15, fontWeight: 600, overflowWrap: 'anywhere' }}>{block.fileName}</div>
                        <p role="status" style={{ margin: 0, fontSize: 13, color: arkmeTheme.tertiary }}>{tr('正在加载并解析表格…')}</p>
                      </div>
              )
                : inlineRich ? (
                  richPreview !== undefined
                    ? richPreview.kind === 'svg'
                      ? <SafeSvgPreview bytes={richPreview.bytes} alt={block.fileName} style={mediaStyle} />
                      : <Suspense fallback={lazyFallback}>
                          {richPreview.kind === 'pdf'
                            ? <LazyArkmePdfViewer {...richShellProps} bytes={richPreview.bytes} />
                            : richPreview.kind === 'text-code'
                              ? <LazyArkmeCodeTextViewer {...richShellProps} document={richPreview.document} />
                              : richPreview.kind === 'docx' || richPreview.kind === 'pptx'
                                ? <LazyArkmeDocxPptxViewer {...richShellProps} document={richPreview.document} />
                                : <LazyArkmeZipViewer {...richShellProps} archive={richPreview.archive} />}
                        </Suspense>
                    : richError !== ''
                      ? <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 14, padding: '16px 0' }}>
                          <ArkmeFileIcon fileName={block.fileName} mimeType={block.mimeType} size={56} />
                          <div style={{ fontSize: 15, fontWeight: 600, overflowWrap: 'anywhere' }}>{block.fileName}</div>
                          <p role="alert" style={{ margin: 0, fontSize: 13 }}>{richError}</p>
                          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
                            <button type="button" onClick={preview} style={filePanelActionStyle}>{tr('重试预览')}</button>
                            {!nativeOpenUnavailable && <button type="button" onClick={nativeOpen.open} disabled={nativeOpen.opening} style={primaryActionStyle}>{nativeOpen.opening ? tr('正在打开…') : tr('本机打开')}</button>}
                          </div>
                        </div>
                      : <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 12, padding: '24px 0' }}>
                          <ArkmeFileIcon fileName={block.fileName} mimeType={block.mimeType} size={48} />
                          <div style={{ fontSize: 15, fontWeight: 600, overflowWrap: 'anywhere' }}>{block.fileName}</div>
                          <p role="status" style={{ margin: 0, fontSize: 13, color: arkmeTheme.tertiary }}>{tr('正在加载并解析文件…')}</p>
                        </div>
                )
                  : markdownFile ? <div style={{ maxHeight: fillTextWindow ? undefined : contentMaxHeight, flex: fillTextWindow ? '1 1 0' : undefined, minHeight: fillTextWindow ? 0 : undefined, overflow: 'auto', overflowWrap: 'anywhere' }}>{text === undefined ? !error && <p role="status">{tr("正在加载文件...")}</p> : <MarkdownText text={text} {...markdownLabelProps} />}</div>
                    : null}
      {filePanel && !showFullChromeViewer && <div style={{ marginTop: 16, flexShrink: fillTextWindow ? 0 : undefined }}>
        <div role="group" aria-label={tr("文件操作")} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, ...(fillTextWindow ? { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', maxWidth: 488, marginInline: 'auto' } : {}) }}>
          {!showContent && <button type="button" aria-label={tr("打开文件")} disabled={openBusy || openUnavailable} onClick={systemFile ? nativeOpen.open : preview}
            style={{ ...filePanelActionStyle, opacity: openBusy || openUnavailable ? .5 : 1, cursor: openBusy ? 'progress' : openUnavailable ? 'default' : 'pointer' }}>{tr("打开")}</button>}
          <button type="button" aria-label={tr("另存为文件")} disabled={download.saving || unavailable} onClick={() => { void download.save() }}
            style={{ ...filePanelActionStyle, opacity: download.saving || unavailable ? .5 : 1, cursor: download.saving ? 'progress' : unavailable ? 'default' : 'pointer' }}>{tr("另存为")}</button>
          <button type="button" aria-label={tr("打开文件夹")} disabled={nativeOpen.opening || original.localRef === undefined} onClick={nativeOpen.openFolder}
            title={original.localRef === undefined ? '请先打开或另存为文件' : '打开 Arkme 已接收文件所在的文件夹'}
            style={{ ...filePanelActionStyle, opacity: nativeOpen.opening || original.localRef === undefined ? .5 : 1, cursor: nativeOpen.opening ? 'progress' : original.localRef === undefined ? 'default' : 'pointer' }}>{tr("打开文件夹")}</button>
        </div>
        {nativeOpen.opening && <p role="status">{tr("正在打开…")}</p>}
        {showContent && nativeOpen.error && <p role="alert">{nativeOpen.error}</p>}
        {download.saving && <p role="status">{tr("正在保存...")}</p>}
        {download.notice && (!standalone || download.notice !== '保存成功') && <p role="status">{download.notice}</p>}
      </div>}
      {error && <div><p role="alert">{error}</p><button type="button" onClick={preview} style={filePanelActionStyle}>{tr("重试预览")}</button></div>}
      <ArkmeFileActionToast notice={actionNotice} style={{ position: 'absolute', left: 74, right: 74, bottom: showFullChromeViewer ? 48 : -8 }} />
      {(!showFullChromeViewer || blocks.length > 1) && <div style={{ position: fillWindow ? 'static' : standalone ? 'fixed' : 'absolute', flexShrink: fillWindow ? 0 : undefined, left: 0, right: 0, bottom: standalone ? 0 : -56, color: standalone ? arkmeTheme.text : 'white', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {(!standalone || blocks.length > 1) && <><ArkmeFileActionNavButton label={tr("上一个文件")} direction="left" disabled={previousDisabled} onClick={() => { if (!previousDisabled) { if (navigation) navigation.previous?.(); else onSelect?.(blocks[index - 1]!) } }} />
        {standalone ? <span style={{ padding: "0 16px" }}>{index + 1} / {blocks.length}</span> : <span aria-hidden style={fileActionWideGapStyle} />}
        <ArkmeFileActionNavButton label={tr("下一个文件")} direction="right" disabled={nextDisabled} onClick={() => { if (!nextDisabled) { if (navigation) navigation.next?.(); else onSelect?.(blocks[index + 1]!) } }} /></>}
        {!filePanel && <>
          <span aria-hidden style={fileActionWideGapStyle} />
          <ImageCopyAction block={block} sources={{ localOriginalRef: original.localRef ?? block.localFileRef, remoteOriginalRef: block.originalRef, previewUrl: mediaUrl(block) ?? (block.mediaRef === '' || block.mediaRef === block.localFileRef ? undefined : `/arkme-self/api/media?ref=${encodeURIComponent(block.mediaRef)}`), image: () => previewImage.current }} onNotice={showActionNotice} />
          <VideoCopyAction block={block} original={original} onNotice={showActionNotice} />
          <span aria-hidden style={{ width: 12, flex: 'none' }} />
          <FileDownloadAction block={block} original={original} download={download} />
        </>}
      </div>}
    </div>
  </div>, document.body)
}
