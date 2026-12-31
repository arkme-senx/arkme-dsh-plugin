// PARITY_SPEC: docs/feature-parity/dsh-default-model-and-arko-file-attachment.md (跨端对齐必读：云端 Arko 单文件/最多9图互斥与文件卡片渲染)
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { ArkmeContentBlock, ArkmeResolvedAssetLink } from '../types.js'
import { ARKO_IMAGE_DRAFT_MAX_BYTES } from '../arko-image-contract.js'
import { ARKO_INPUT_FILE_MAX_BYTES, isAllowedArkoInputFileMime } from '../arko-turn-contract.js'
import { callArkme } from './api.js'
import { prepareComposerAttachments } from './attachment-preparation.js'
import { formatAttachmentBytes, isSupportedArkoImageMime, resolveAttachmentMimeType } from './arko/floating-companion-helpers.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeAttachmentsPending, arkmeAttachmentId, arkmeAttachmentMetadata, arkmeComposerDraftStore, type ArkmeComposerAttachment } from './composer-draft-store.js'
import { ArkmeAttachmentStrip } from './ArkmeAttachmentStrip.js'
import { ArkmeFileIcon } from './ArkmeFileIcon.js'
import { isAdmittedBrowserMediaUrl, renderAdmittedMediaImage } from './admitted-media-image.js'
import { ArkmeMediaPreview, arkmeContentMediaUrl } from './ArkmeRichContent.js'
import { localFileBlock } from './file-send-tasks.js'
import { galleryImageDimensions, rememberGalleryImageDimensions } from './media-gallery-layout.js'
import { mediaPresentationStore } from './media-presentation-store.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr } from './locale.js'

export const ARKO_INPUT_FILE_ACCEPT = '.pdf,.txt,.md,.markdown,.csv,.json,.docx,.xls,.xlsx,.pptx,.zip,.mp3,.wav,.m4a,.ogg,.mp4'

function isImageComposerAttachment(attachment: ArkmeComposerAttachment): boolean {
  const meta = arkmeAttachmentMetadata(attachment)
  return isSupportedArkoImageMime(meta.mimeType)
}

function arkoAccountScope(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  return auth?.status === 'authenticated' ? `${auth.environment}:${String(auth.userId)}` : undefined
}

export function useArkoImageDraft(userId: number | undefined, draftKey: string | undefined, onError: (message: string) => void) {
  const draft = useSyncExternalStore(arkmeComposerDraftStore.subscribe,
    () => arkmeComposerDraftStore.get(draftKey), () => arkmeComposerDraftStore.get(undefined))
  const addDocuments = (files: readonly File[]) => {
    if (userId === undefined || draftKey === undefined || files.length === 0) return
    const first = files[0]!
    const mime = resolveAttachmentMimeType(first)
    if (!isAllowedArkoInputFileMime(mime)) {
      onError(tr('暂不支持该文件类型（支持 PDF/Word/Excel/PPT/TXT/MD/CSV/JSON/ZIP/音视频）'))
      return
    }
    if (first.size <= 0 || first.size > ARKO_INPUT_FILE_MAX_BYTES) {
      onError(tr('文件为空或超过 100 MiB 限制'))
      return
    }
    onError(files.length > 1 ? tr('单条消息最多附加 1 个文件，已选择第一个文件') : '')
    const current = arkmeComposerDraftStore.get(draftKey).attachments
    for (const item of current) {
      arkmeComposerDraftStore.removeAttachment(draftKey, arkmeAttachmentId(item))
    }
    try { prepareComposerAttachments(draftKey, userId, [first], { arkoInput: true }) }
    catch (error) { onError(error instanceof Error ? error.message : tr('文件准备失败，请重试')) }
  }
  const add = (files: readonly File[]) => {
    if (userId === undefined || draftKey === undefined || files.length === 0) return
    const normalized = files.map(file => {
      const mime = resolveAttachmentMimeType(file)
      const isImage = isSupportedArkoImageMime(mime)
      const isSupportedDoc = !isImage && isAllowedArkoInputFileMime(mime)
      return { file, isImage, isSupportedDoc }
    })
    const imageFiles = normalized.filter(item => item.isImage).map(item => item.file)
    const supportedDocFiles = normalized.filter(item => item.isSupportedDoc).map(item => item.file)
    const nonImageFiles = normalized.filter(item => !item.isImage).map(item => item.file)
    if (imageFiles.length === 0) {
      addDocuments(nonImageFiles)
      return
    }
    const hasValidImage = imageFiles.some(file => file.size > 0 && file.size <= ARKO_IMAGE_DRAFT_MAX_BYTES)
    if (!hasValidImage) {
      onError(tr('图片为空或超过 20 MiB 限制'))
      return
    }
    onError(supportedDocFiles.length > 0 ? tr('单条消息支持「最多 9 张图片」或「1 个文件」，已优先添加图片，文件请另发一条') : '')
    const current = arkmeComposerDraftStore.get(draftKey).attachments
    for (const item of current) {
      if (!isImageComposerAttachment(item)) {
        arkmeComposerDraftStore.removeAttachment(draftKey, arkmeAttachmentId(item))
      }
    }
    // Preserve relative order of images and unsupported files so AttachmentPreparationQueue surfaces per-tile error cards for unsupported drops, while supported doc files in a mixed batch stay excluded with the mutual-exclusion notice above.
    const batchForQueue = normalized.filter(item => item.isImage || !item.isSupportedDoc).map(item => item.file)
    try { prepareComposerAttachments(draftKey, userId, batchForQueue, { arkoInput: true }) }
    catch (error) { onError(error instanceof Error ? error.message : tr('图片准备失败，请重试')) }
  }
  return {
    preparing: arkmeAttachmentsPending(draft.attachments) ? tr('正在准备附件…') : '',
    add,
    addFiles: addDocuments,
  }
}

export function ArkoImageDraftStrip({ attachments, draftKey, disabled }: {
  attachments: readonly ArkmeComposerAttachment[]; draftKey: string | undefined; disabled: boolean
}) {
  const [preview, setPreview] = useState<ArkmeContentBlock>()
  const blocks = attachments.flatMap((attachment, index) => attachment.localFile ? [localFileBlock(attachment.localFile, index)] : [])
  return <>
    <ArkmeAttachmentStrip attachments={attachments} disabled={disabled}
      onMove={(from, to) => arkmeComposerDraftStore.moveAttachment(draftKey, from, to)}
      onRemove={attachment => arkmeComposerDraftStore.removeAttachment(draftKey, arkmeAttachmentId(attachment))}
      canPreview={attachment => attachment.localFile !== undefined}
      onPreview={attachment => { if (attachment.localFile) setPreview(localFileBlock(attachment.localFile)) }} />
    {preview && createPortal(<ArkmeMediaPreview selected={preview} blocks={blocks} onSelect={setPreview}
      onClose={() => setPreview(undefined)} openLocalFile={false} />, document.body)}
  </>
}

function ArkoMessageImage({ block, single, onOpen }: { block: ArkmeContentBlock; single: boolean; onOpen(): void }) {
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [loadedSrc, setLoadedSrc] = useState<string>()
  const scope = useSyncExternalStore(arkmeAuthStore.subscribe, arkoAccountScope, () => undefined)
  const stableKey = block.fileAssetUid ? `arko:${block.fileAssetUid}` : (block.mediaRef ? `arko-ref:${block.mediaRef}` : undefined)
  const cached = useSyncExternalStore(
    useCallback(listener => mediaPresentationStore.subscribe(scope, stableKey, listener), [scope, stableKey]),
    useCallback(() => mediaPresentationStore.current(scope, stableKey), [scope, stableKey]),
    () => undefined,
  )
  const src = `${arkmeContentMediaUrl(block)}&retry=${attempt}`
  const coldReady = loadedSrc === src
  const useL1 = !coldReady && cached !== undefined
  const activeFence = useRef<ReturnType<typeof mediaPresentationStore.captureFence>>()
  const dims = block.imageDimensions ?? (stableKey ? galleryImageDimensions(stableKey) : undefined)
  const boxWidth = single ? 280 : 132
  const boxAspect = dims && dims.width > 0 && dims.height > 0 ? `${String(dims.width)} / ${String(dims.height)}` : (single ? '4 / 3' : '1 / 1')

  useEffect(() => {
    if (!useL1) return
    return mediaPresentationStore.retain(scope, stableKey)
  }, [useL1, scope, stableKey, cached?.src])

  useEffect(() => {
    if (useL1 || !scope || !stableKey) return
    activeFence.current = mediaPresentationStore.captureFence(scope, [], stableKey)
  }, [useL1, scope, stableKey, src])

  if (failed) return <button type="button" onClick={event => {
    event.stopPropagation()
    setAttempt(value => value + 1)
    setFailed(false)
  }}>{block.fileName} · {tr('加载失败，点击重试')}</button>
  const imageStyle = { display: 'block', borderRadius: 8, maxWidth: '100%', width: boxWidth, maxHeight: 260, objectFit: 'contain' as const }
  return <button type="button" aria-label={tr('预览图片：{v0}', { v0: block.fileName })}
    onClick={event => { event.stopPropagation(); onOpen() }}
    style={{ position: 'relative', display: 'inline-flex', padding: 0, border: 0, borderRadius: 8, overflow: 'hidden', background: 'transparent', cursor: 'pointer', maxWidth: '100%', ...(!useL1 && !coldReady ? { width: boxWidth, aspectRatio: boxAspect, maxHeight: 260 } : {}) }}>
    {useL1 && cached ? (
      <img
        src={cached.src}
        alt={block.fileName}
        loading="eager"
        decoding="async"
        style={imageStyle}
        onError={() => {
          if (scope && stableKey) mediaPresentationStore.invalidateItem(scope, stableKey)
          setFailed(true)
        }}
      />
    ) : (
      <>
        {!coldReady && isAdmittedBrowserMediaUrl(src) && (
          <span
            data-arkme-image-loading
            aria-hidden
            className="arkme-media-shimmer"
            style={{ position: 'absolute', inset: 0, borderRadius: 'inherit', pointerEvents: 'none' }}
          />
        )}
        {renderAdmittedMediaImage({
          src,
          alt: block.fileName,
          loading: 'lazy',
          onLoad: event => {
            setLoadedSrc(src)
            if (stableKey) {
              rememberGalleryImageDimensions(stableKey, event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)
              if (scope) {
                mediaPresentationStore.captureImageElement(scope, stableKey, [], event.currentTarget, {
                  ...(block.mimeType ? { mimeType: block.mimeType } : {}),
                  ...(activeFence.current ? { fence: activeFence.current } : {}),
                })
              }
            }
          },
          onError: () => { setFailed(true) },
          style: imageStyle,
        })}
      </>
    )}
  </button>
}

function ArkoMessageFileCard({ block, onOpen }: { block: ArkmeContentBlock; onOpen?: (resolved: ArkmeContentBlock) => void }) {
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  const resolvedRef = useRef<ArkmeContentBlock>()
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  useEffect(() => {
    resolvedRef.current = undefined
    setResolving(false)
    setResolveFailed(false)
  }, [block.mediaRef, block.fileAssetUid])

  const sizeText = block.size > 0 ? formatAttachmentBytes(block.size) : ''
  const canOpenDirect = block.mediaRef !== ''
  const canResolveOnDemand = !canOpenDirect && block.fileAssetUid !== ''
  const unavailable = !canOpenDirect && !canResolveOnDemand

  const handleClick = async () => {
    if (onOpen === undefined || unavailable || resolving) return
    if (canOpenDirect) {
      onOpen(block)
      return
    }
    if (resolvedRef.current !== undefined) {
      onOpen(resolvedRef.current)
      return
    }
    const startScope = arkoAccountScope()
    setResolving(true)
    setResolveFailed(false)
    try {
      const resolved = await callArkme<ArkmeResolvedAssetLink>('files.asset.resolve', {
        fileAssetUid: block.fileAssetUid,
        ...(block.fileName ? { fileNameHint: block.fileName } : {}),
        ...(block.mimeType ? { mimeHint: block.mimeType } : {}),
      })
      if (!mountedRef.current || arkoAccountScope() !== startScope) return
      const nextBlock: ArkmeContentBlock = {
        ...resolved.block,
        kind: 'file',
        fileName: block.fileName || resolved.block.fileName,
        size: block.size > 0 ? block.size : resolved.block.size,
        sortOrder: block.sortOrder,
      }
      resolvedRef.current = nextBlock
      onOpen(nextBlock)
    } catch {
      if (mountedRef.current && arkoAccountScope() === startScope) {
        setResolveFailed(true)
      }
    } finally {
      if (mountedRef.current) setResolving(false)
    }
  }

  const subtitle = unavailable
    ? tr('文件暂不可用')
    : resolving
      ? tr('正在加载文件…')
      : resolveFailed
        ? tr('文件加载失败，点击重试')
        : (sizeText || block.mimeType || tr('文件附件'))

  const content = (
    <span style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: 8,
      maxWidth: 280,
      padding: '8px 10px',
      borderRadius: 10,
      border: `1px solid ${resolveFailed ? arkmeTheme.danger : arkmeTheme.border}`,
      background: arkmeTheme.layer1,
      color: arkmeTheme.text,
      textAlign: 'left',
    }}>
      <ArkmeFileIcon fileName={block.fileName} mimeType={block.mimeType} size={28} />
      <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={{ fontSize: 13, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {block.fileName}
        </span>
        <span style={{ fontSize: 11, color: resolveFailed ? arkmeTheme.danger : arkmeTheme.secondary }}>
          {subtitle}
        </span>
      </span>
    </span>
  )
  if (unavailable || onOpen === undefined) {
    return <span data-arkme-arko-file-card="true">{content}</span>
  }
  return (
    <button
      type="button"
      data-arkme-arko-file-card="true"
      disabled={resolving}
      aria-label={tr('预览文件：{v0}', { v0: block.fileName })}
      onClick={event => { event.stopPropagation(); void handleClick() }}
      style={{ padding: 0, border: 0, background: 'transparent', cursor: resolving ? 'progress' : 'pointer', maxWidth: '100%' }}
    >
      {content}
    </button>
  )
}

export function ArkoMessageImages({ blocks = [] }: { blocks?: readonly ArkmeContentBlock[] }) {
  const [preview, setPreview] = useState<ArkmeContentBlock>()
  if (!blocks.length) return null
  const imageBlocks = blocks.filter(block => block.kind === 'image')
  const fileBlocks = blocks.filter(block => block.kind !== 'image')
  const previewableBlocks = blocks.filter(block => block.mediaRef !== '')
  const previewGallery = preview !== undefined && !previewableBlocks.some(b => b.mediaRef === preview.mediaRef)
    ? [...previewableBlocks, preview]
    : previewableBlocks
  return <div aria-label={imageBlocks.length > 0 && fileBlocks.length === 0 ? tr('消息图片') : tr('消息附件')} style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
    {imageBlocks.map((block, index) => block.mediaRef === ''
      ? <span key={`img:${index}:${block.fileAssetUid}`} style={{ padding: 12, color: arkmeTheme.secondary }}>{tr('图片暂不可用')} · {block.fileName}</span>
      : <ArkoMessageImage key={`img:${index}:${block.mediaRef}`} block={block} single={imageBlocks.length === 1 && fileBlocks.length === 0} onOpen={() => { setPreview(block) }} />)}
    {fileBlocks.map((block, index) => (
      <ArkoMessageFileCard
        key={`file:${index}:${block.fileAssetUid || block.mediaRef}`}
        block={block}
        {...(block.mediaRef !== '' || block.fileAssetUid !== '' ? { onOpen: resolved => { setPreview(resolved) } } : {})}
      />
    ))}
    {preview && typeof document !== 'undefined' && createPortal(<ArkmeMediaPreview selected={preview} blocks={previewGallery}
      onSelect={setPreview} onClose={() => setPreview(undefined)} openLocalFile={false} />, document.body)}
  </div>
}
