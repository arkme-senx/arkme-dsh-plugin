import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { ArkmeFileReception } from '../file-transfer-contract.js'
import type { ArkmeContentBlock } from '../types.js'
import { createArkmeSdk } from '../sdk/index.js'
import { ArkmeMediaAccessContext, useArkmeMediaUrl } from './media-access.js'
import { arkmeAuthStore } from './auth-store.js'
import { AttachmentPreviewSurface } from './attachment-preview-window.js'

const sdk = createArkmeSdk()

export type ArkmeFileActionNoticeKind = 'progress' | 'success' | 'error'
export interface ArkmeFileActionNotice {
  message: string
  kind: ArkmeFileActionNoticeKind
}
export type ArkmeFileActionNoticeHandler = (notice: ArkmeFileActionNotice) => void

export interface SavePickerWritable {
  write(data: Blob): Promise<void>
  close(): Promise<void>
  abort(): Promise<void>
  readonly locked?: boolean
  getWriter?: () => unknown
}

export type SavePickerWindow = Window & {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<{
    createWritable(): Promise<SavePickerWritable>
  }>
  WritableStream?: typeof WritableStream
}

export interface ImageCopySources {
  localOriginalRef: string | undefined
  remoteOriginalRef: string | undefined
  previewUrl: string | undefined
  image?: (() => HTMLImageElement | null) | undefined
}

export interface OriginalFileHandle {
  reception: ArkmeFileReception
  localRef: string | undefined
  receive: () => void
}

function isWritableStreamLike(
  value: unknown,
  windowWritable?: typeof WritableStream,
): value is WritableStream<Uint8Array> {
  if (value === null || typeof value !== 'object') return false
  if (typeof WritableStream !== 'undefined' && value instanceof WritableStream) return true
  if (windowWritable !== undefined && value instanceof windowWritable) return true
  const candidate = value as { getWriter?: unknown; locked?: unknown }
  return typeof candidate.getWriter === 'function' && typeof candidate.locked === 'boolean'
}

export function useArkmeFileActionNotice(durationMs = 800) {
  const [notice, setNotice] = useState<ArkmeFileActionNotice>()
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const clearNotice = useCallback(() => {
    if (timer.current !== undefined) {
      clearTimeout(timer.current)
      timer.current = undefined
    }
    setNotice(undefined)
  }, [])
  const showNotice = useCallback((next: ArkmeFileActionNotice) => {
    if (timer.current !== undefined) {
      clearTimeout(timer.current)
      timer.current = undefined
    }
    setNotice(next)
    if (next.kind !== 'progress') {
      timer.current = setTimeout(() => {
        timer.current = undefined
        setNotice(undefined)
      }, durationMs)
    }
  }, [durationMs])
  useEffect(() => () => {
    if (timer.current !== undefined) clearTimeout(timer.current)
  }, [])
  return { notice, showNotice, clearNotice }
}

export async function arkmeClipboardImageBlob(source: Blob | HTMLImageElement): Promise<Blob> {
  const canvas = document.createElement('canvas')
  const image = 'naturalWidth' in source ? source : undefined
  const bitmap = image === undefined ? await createImageBitmap(source as Blob) : undefined
  try {
    canvas.width = image?.naturalWidth ?? bitmap!.width
    canvas.height = image?.naturalHeight ?? bitmap!.height
    const context = canvas.getContext('2d')
    if (context === null) throw new Error('图片转换失败')
    context.drawImage(image ?? bitmap!, 0, 0)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(value => value === null ? reject(new Error('图片转换失败')) : resolve(value), 'image/png')
    })
  } finally {
    bitmap?.close()
    canvas.width = 0
    canvas.height = 0
  }
}

/**
 * Streams a fetch Response into a FileSystemWritableFileStream via pipeTo when supported,
 * avoiding buffering large files (e.g. 500 MB) in memory. Falls back to blob()/arrayBuffer()
 * only when response.body is missing, pipeTo is unavailable, or the sink is a minimal mock.
 */
export async function writeResponseToWritable(
  response: Response,
  writable: SavePickerWritable,
  signal: AbortSignal,
  windowWritable?: typeof WritableStream,
): Promise<'stream' | 'buffered'> {
  const body = response.body
  const canStream = body !== null
    && body !== undefined
    && typeof body.pipeTo === 'function'
    && isWritableStreamLike(writable, windowWritable)

  if (canStream) {
    try {
      signal.throwIfAborted()
      await body.pipeTo(writable, { signal })
      return 'stream'
    } catch (error) {
      if (body.locked !== true && typeof body.cancel === 'function') {
        await body.cancel().catch(() => {})
      }
      if (writable.locked !== true) {
        await writable.abort().catch(() => {})
      }
      throw error
    }
  }

  try {
    signal.throwIfAborted()
    const data = typeof response.blob === 'function'
      ? await response.blob()
      : new Blob([await response.arrayBuffer()])
    signal.throwIfAborted()
    await writable.write(data)
    signal.throwIfAborted()
    await writable.close()
    return 'buffered'
  } catch (error) {
    if (body !== null && body !== undefined && body.locked !== true && typeof body.cancel === 'function') {
      await body.cancel().catch(() => {})
    }
    await writable.abort().catch(() => {})
    throw error
  }
}

/** Browser fallback deliberately reports handoff, not an unverifiable disk-save success. */
export function useArkmeFileDownload(
  block: ArkmeContentBlock,
  original: OriginalFileHandle,
  onNotice?: ArkmeFileActionNoticeHandler | undefined,
  onReceptionUpdate?: (identity: string, value: ArkmeFileReception) => void,
) {
  const mediaUrl = useArkmeMediaUrl()
  const previewDocument = useContext(AttachmentPreviewSurface)
  const document = previewDocument ?? globalThis.document
  const window = (previewDocument?.defaultView ?? globalThis.window) as SavePickerWindow
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const saveController = useRef<AbortController>()
  const { localRef } = original
  const identity = block.fileAssetUid ?? block.localFileRef ?? block.originalRef ?? block.mediaRef
  useEffect(() => () => { saveController.current?.abort() }, [identity])
  useEffect(() => { setNotice(''); setSaved(false); setSaving(false) }, [identity])
  const save = async () => {
    const directUrl = mediaUrl(block)
    if ((directUrl === undefined && localRef === undefined && block.originalRef === undefined) || (saveController.current !== undefined && !saveController.current.signal.aborted)) return
    const controller = new AbortController()
    saveController.current = controller
    setSaving(true)
    setNotice('')
    try {
      const picker = (window as SavePickerWindow).showSaveFilePicker
      // Choose a destination first. Cancelling must not start reception or fetch bytes.
      const handle = picker === undefined ? undefined : await picker.call(window, { suggestedName: block.fileName })
      controller.signal.throwIfAborted()
      let saveRef = localRef
      if (saveRef === undefined && directUrl === undefined) {
        let value = await sdk.receiveFile(block.originalRef!, true, controller.signal)
        const deadline = Date.now() + 120_000
        onReceptionUpdate?.(block.originalRef!, value)
        while (value.state === 'receiving' || value.state === 'missing') {
          if (Date.now() >= deadline) throw new Error('接收文件超时，请重试')
          await new Promise<void>((resolve, reject) => {
            const abort = () => { clearTimeout(timer); reject(controller.signal.reason) }
            const timer = setTimeout(() => { controller.signal.removeEventListener('abort', abort); resolve() }, 750)
            controller.signal.addEventListener('abort', abort, { once: true })
            if (controller.signal.aborted) abort()
          })
          value = await sdk.receiveFile(block.originalRef!, false, controller.signal)
          onReceptionUpdate?.(block.originalRef!, value)
        }
        if (value.state !== 'ready' || value.file === undefined) throw new Error(value.error ?? '原文件不可用')
        saveRef = value.file.fileRef
      }
      controller.signal.throwIfAborted()
      if (handle !== undefined) {
        const response = await fetch(directUrl ?? sdk.localFileUrl(saveRef!, false), { signal: controller.signal })
        if (!response.ok) {
          await response.body?.cancel?.().catch(() => {})
          throw new Error('原文件已不可用，请重新接收')
        }
        controller.signal.throwIfAborted()
        const writable = await handle.createWritable()
        await writeResponseToWritable(response, writable, controller.signal, window.WritableStream)
        if (!controller.signal.aborted) {
          setNotice('保存成功')
          setSaved(true)
          onNotice?.({ message: '保存成功', kind: 'success' })
        }
      } else {
        const link = document.createElement('a')
        link.href = directUrl ?? sdk.localFileUrl(saveRef!, true)
        link.download = block.fileName
        document.body.append(link)
        link.click()
        link.remove()
        setNotice('已交给浏览器下载')
        onNotice?.({ message: '已交给浏览器下载', kind: 'success' })
      }
    } catch (error) {
      if (!controller.signal.aborted && !(typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError')) {
        const message = error instanceof Error ? error.message : '保存失败，请重试'
        setNotice(message)
        onNotice?.({ message, kind: 'error' })
      }
    } finally {
      if (saveController.current === controller) {
        saveController.current = undefined
        setSaving(false)
      }
    }
  }
  return { notice, saving, saved, save }
}

export function useArkmeImageCopy(block: ArkmeContentBlock, sources: ImageCopySources, onNotice?: ArkmeFileActionNoticeHandler) {
  const mediaAccess = useContext(ArkmeMediaAccessContext)
  const accessUrl = mediaAccess?.url(block)
  const previewDocument = useContext(AttachmentPreviewSurface)
  const previewWindow = previewDocument?.defaultView
  const navigator = previewWindow?.navigator ?? globalThis.navigator
  const { localOriginalRef, remoteOriginalRef, previewUrl } = sources
  const imageIdentity = block.fileAssetUid ?? block.mediaRef
  const [copying, setCopying] = useState(false)
  const copyController = useRef<AbortController>()
  useEffect(() => {
    setCopying(false)
    return () => { copyController.current?.abort(); copyController.current = undefined }
  }, [imageIdentity, accessUrl])
  const copy = async () => {
    if (block.kind !== 'image' || copyController.current !== undefined) return
    const clipboardWrite = typeof navigator === 'undefined' ? undefined : navigator.clipboard?.write?.bind(navigator.clipboard)
    const ClipboardItemConstructor = (previewWindow as (Window & { ClipboardItem?: typeof ClipboardItem }) | null | undefined)?.ClipboardItem ?? (typeof ClipboardItem === 'undefined' ? undefined : ClipboardItem)
    if (clipboardWrite === undefined || ClipboardItemConstructor === undefined || typeof fetch === 'undefined' || (localOriginalRef === undefined && remoteOriginalRef === undefined && previewUrl === undefined)) {
      onNotice?.({ message: '复制失败', kind: 'error' })
      return
    }
    const controller = new AbortController()
    copyController.current = controller
    setCopying(true)
    onNotice?.({ message: '复制中...', kind: 'progress' })
    const auth = arkmeAuthStore.getSnapshot().auth
    const stopAuth = arkmeAuthStore.subscribe(() => {
      const next = arkmeAuthStore.getSnapshot().auth
      if (auth?.status !== next?.status || auth?.userId !== next?.userId || auth?.environment !== next?.environment) controller.abort()
    })
    controller.signal.addEventListener('abort', stopAuth, { once: true })
    try {
      const urls = [...new Set([
        localOriginalRef === undefined ? undefined : sdk.localFileUrl(localOriginalRef, false),
        remoteOriginalRef === undefined ? undefined : `/arkme-self/api/media?ref=${encodeURIComponent(remoteOriginalRef)}`,
        previewUrl,
      ].filter((url): url is string => url !== undefined))]
      const prepare = async () => {
        for (const url of urls) {
          try {
            controller.signal.throwIfAborted()
            // Reuse only this candidate's fully loaded pixels; a preview never outranks the original.
            // Guarded or controlled-share sources must re-authorize via `/api/media` on every copy.
            const liveCopyReauth = mediaAccess?.requireLiveCopyReauth === true
            const loaded = mediaAccess?.subscribeReadState === undefined && !liveCopyReauth ? sources.image?.() : undefined
            if (loaded?.isConnected && loaded.complete && loaded.naturalWidth > 0 && loaded.naturalHeight > 0) {
              try {
                const expected = new URL(url, loaded.ownerDocument.baseURI).href
                if (loaded.currentSrc === expected && loaded.src === expected) {
                  const image = await arkmeClipboardImageBlob(loaded)
                  controller.signal.throwIfAborted()
                  return image
                }
              } catch { controller.signal.throwIfAborted() }
            }
            const response = await fetch(url, liveCopyReauth ? { signal: controller.signal, cache: 'no-store' } : { signal: controller.signal })
            if (!response.ok) throw new Error('图片不可用')
            const blob = await response.blob()
            controller.signal.throwIfAborted()
            const image = await arkmeClipboardImageBlob(blob)
            controller.signal.throwIfAborted()
            return image
          } catch (error) {
            controller.signal.throwIfAborted()
            if (url === urls.at(-1)) throw error
          }
        }
        throw new Error('图片不可用')
      }
      const image = prepare()
      void image.catch(() => {})
      await clipboardWrite([new ClipboardItemConstructor({ 'image/png': image })])
      controller.signal.throwIfAborted()
      onNotice?.({ message: '已复制', kind: 'success' })
    } catch (error) {
      if (!controller.signal.aborted && !(typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError')) {
        onNotice?.({ message: '复制失败', kind: 'error' })
      }
    } finally {
      controller.abort()
      if (copyController.current === controller) {
        copyController.current = undefined
        setCopying(false)
      }
    }
  }
  return { copying, copy }
}

export function useArkmeNativeFileOpen(
  block: ArkmeContentBlock,
  original: OriginalFileHandle,
  onOpened: () => void,
) {
  const [pendingOpenIdentity, setPendingOpenIdentity] = useState<string>()
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  const openController = useRef<AbortController>()
  const identity = block.fileAssetUid ?? block.localFileRef ?? block.originalRef ?? block.mediaRef
  useEffect(() => {
    setPendingOpenIdentity(undefined)
    setOpening(false)
    setError('')
    return () => openController.current?.abort()
  }, [identity])
  const openLocal = async (fileRef: string, target: 'file' | 'folder' = 'file') => {
    if (openController.current !== undefined && !openController.current.signal.aborted) return
    const controller = new AbortController()
    openController.current = controller
    setOpening(true)
    setError('')
    try {
      if (target === 'folder') await sdk.openLocalFileFolder(fileRef, controller.signal)
      else await sdk.openLocalFile(fileRef, controller.signal)
      if (!controller.signal.aborted && target === 'file') onOpened()
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : target === 'folder' ? '文件夹打开失败，请重试' : '文件打开失败，请重试')
      }
    } finally {
      if (openController.current === controller) {
        openController.current = undefined
        if (!controller.signal.aborted) setOpening(false)
      }
    }
  }
  useEffect(() => {
    if (pendingOpenIdentity !== identity || original.localRef === undefined) return
    setPendingOpenIdentity(undefined)
    void openLocal(original.localRef)
  }, [pendingOpenIdentity, identity, original.localRef])
  useEffect(() => {
    if (pendingOpenIdentity !== identity || original.reception.state !== 'failed') return
    setPendingOpenIdentity(undefined)
    setError(original.reception.error ?? '文件接收失败，请重试')
  }, [pendingOpenIdentity, identity, original.reception.state, original.reception.error])
  const open = () => {
    setError('')
    if (original.localRef !== undefined) { void openLocal(original.localRef); return }
    if (block.originalRef === undefined) { setError('原文件不可用'); return }
    setPendingOpenIdentity(identity)
    original.receive()
  }
  return { opening, error, open, openFolder: () => { if (original.localRef !== undefined) void openLocal(original.localRef, 'folder') } }
}
