import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { ArkmeContentBlock } from '../types.js'
import { prepareComposerAttachments } from './attachment-preparation.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeAttachmentsPending, arkmeAttachmentId, arkmeComposerDraftStore, type ArkmeComposerAttachment } from './composer-draft-store.js'
import { ArkmeAttachmentStrip } from './ArkmeAttachmentStrip.js'
import { isAdmittedBrowserMediaUrl, renderAdmittedMediaImage } from './admitted-media-image.js'
import { ArkmeMediaPreview, arkmeContentMediaUrl } from './ArkmeRichContent.js'
import { localFileBlock } from './file-send-tasks.js'
import { galleryImageDimensions, rememberGalleryImageDimensions } from './media-gallery-layout.js'
import { mediaPresentationStore } from './media-presentation-store.js'
import { arkmeTheme } from './arkme-theme.js'
import { tr } from './locale.js'

function arkoAccountScope(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  return auth?.status === 'authenticated' ? `${auth.environment}:${String(auth.userId)}` : undefined
}

export function useArkoImageDraft(userId: number | undefined, draftKey: string | undefined, onError: (message: string) => void) {
  const draft = useSyncExternalStore(arkmeComposerDraftStore.subscribe,
    () => arkmeComposerDraftStore.get(draftKey), () => arkmeComposerDraftStore.get(undefined))
  return {
    preparing: arkmeAttachmentsPending(draft.attachments) ? tr('正在准备图片…') : '',
    add: (files: readonly File[]) => {
      if (userId === undefined || draftKey === undefined) return
      onError('')
      try { prepareComposerAttachments(draftKey, userId, files, true) }
      catch (error) { onError(error instanceof Error ? error.message : tr('图片准备失败，请重试')) }
    },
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

export function ArkoMessageImages({ blocks = [] }: { blocks?: readonly ArkmeContentBlock[] }) {
  const [preview, setPreview] = useState<ArkmeContentBlock>()
  if (!blocks.length) return null
  return <div aria-label={tr('消息图片')} style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
    {blocks.map((block, index) => block.mediaRef === ''
      ? <span key={`${index}:${block.fileAssetUid}`} style={{ padding: 12, color: arkmeTheme.secondary }}>{tr('图片暂不可用')} · {block.fileName}</span>
      : <ArkoMessageImage key={`${index}:${block.mediaRef}`} block={block} single={blocks.length === 1} onOpen={() => { setPreview(block) }} />)}
    {preview && createPortal(<ArkmeMediaPreview selected={preview} blocks={[...blocks].filter(block => block.mediaRef !== '')}
      onSelect={setPreview} onClose={() => setPreview(undefined)} openLocalFile={false} />, document.body)}
  </div>
}
