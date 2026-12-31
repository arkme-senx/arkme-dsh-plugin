import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ArkmeImagePayload } from '../types.js'
import { callArkme } from './api.js'
import { arkmeAuthStore } from './auth-store.js'
import { WorldImagePreviewDialog } from './ArkmeWorldSurface.js'
import { mediaPresentationStore } from './media-presentation-store.js'
import { invalidateWorldImages, subscribeWorldImageInvalidation } from './world-image-cache.js'
import { withArkmeReadDeadline } from './read-deadline.js'
import { arkmeTheme as c } from './arkme-theme.js'
import { tr } from './locale.js'

// Private originals use their own authorized reader, never the public World image cache.
let active = 0
const waiting: { start(): void; cancel(): void }[] = []
export function readTeamWorldImage(
  imageRef: string,
  signal: AbortSignal,
  options?: { thumbnail?: boolean },
): Promise<ArkmeImagePayload> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return }
    if (waiting.length >= 80) { reject(Error(tr('图片读取繁忙，请重试'))); return }
    const task = {
      cancel() { const index = waiting.indexOf(task); if (index >= 0) waiting.splice(index, 1); reject(signal.reason) },
      start() {
        signal.removeEventListener('abort', task.cancel)
        if (signal.aborted) { reject(signal.reason); return }
        active++
        const params = options?.thumbnail === true ? { imageRef, thumbnail: true } : { imageRef }
        void withArkmeReadDeadline(s => callArkme<ArkmeImagePayload>('image.read', params, s), signal).then(resolve, reject).finally(() => { active--; drain() })
      },
    }
    signal.addEventListener('abort', task.cancel, { once: true }); waiting.push(task); drain()
  })
}
function drain() { while (active < 2 && waiting.length) waiting.shift()!.start() }
function teamWorldAccountScope(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  return auth?.status === 'authenticated' ? `${auth.environment}:${String(auth.userId)}` : undefined
}
function isTeamWorldAccessDenied(error: unknown): boolean {
  const body = (error as { body?: { code?: string; retryable?: boolean } })?.body
  const status = (error as { status?: unknown; httpStatus?: unknown })?.status ?? (error as { httpStatus?: unknown })?.httpStatus
  const code = String(body?.code ?? (error as { code?: string })?.code ?? '')
  return status === 401 || status === 403 || status === 404 || status === 409
    || /^(team-world-not-accessible|team-world-invalid|team-world-content-conflict|team-not_accessible|auth-http-401|auth-http-403|login-)/.test(code)
    || (code === 'media-fetch-failed' && body?.retryable === false)
}
function Image({ imageRef, large = false, zoomed = false, thumbnailSize = 120 }: { imageRef: string; large?: boolean; zoomed?: boolean; thumbnailSize?: number }) {
  const node = useRef<HTMLSpanElement>(null)
  const scope = useSyncExternalStore(arkmeAuthStore.subscribe, teamWorldAccountScope, () => undefined)
  const cacheKey = `team-world:${imageRef}`
  const cachedThumb = useSyncExternalStore(
    useCallback(listener => mediaPresentationStore.subscribe(scope, cacheKey, listener), [scope, cacheKey]),
    useCallback(() => mediaPresentationStore.current(scope, cacheKey), [scope, cacheKey]),
    () => undefined,
  )
  const [visible, setVisible] = useState(() => large || cachedThumb !== undefined)
  const [fullUrl, setFullUrl] = useState('')
  const [error, setError] = useState(false)
  const [revoked, setRevoked] = useState(false)
  useEffect(() => mediaPresentationStore.retain(scope, cacheKey), [scope, cacheKey, cachedThumb?.src])
  useEffect(() => {
    setRevoked(false)
    return subscribeWorldImageInvalidation(imageRef, () => {
      setRevoked(true)
      setFullUrl('')
      setError(true)
      if (scope) mediaPresentationStore.invalidateItem(scope, cacheKey)
    })
  }, [imageRef, scope, cacheKey])
  useEffect(() => {
    if (large || cachedThumb !== undefined || typeof IntersectionObserver === 'undefined') { setVisible(true); return }
    const observer = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)), { rootMargin: '160px' })
    if (node.current) observer.observe(node.current)
    return () => observer.disconnect()
  }, [large, cachedThumb])
  useEffect(() => {
    setFullUrl('')
    if (revoked) { setError(true); return }
    setError(false)
    if (!visible) return
    if (!large && cachedThumb !== undefined) return
    const controller = new AbortController()
    let objectURL = ''
    const fence = scope ? mediaPresentationStore.captureFence(scope, [`team-world:${imageRef}`], cacheKey) : undefined
    const stop = subscribeWorldImageInvalidation(imageRef, () => {
      controller.abort()
      setRevoked(true)
      setFullUrl('')
      setError(true)
      if (scope) mediaPresentationStore.invalidateItem(scope, cacheKey)
      if (objectURL) { URL.revokeObjectURL(objectURL); objectURL = '' }
    })
    void readTeamWorldImage(imageRef, controller.signal, large ? undefined : { thumbnail: true }).then(image => {
      if (controller.signal.aborted) return
      if (!large && scope) {
        const stored = mediaPresentationStore.putBase64(scope, cacheKey, [`team-world:${imageRef}`], image.dataBase64, {
          mediaType: image.mediaType,
          variant: 'thumb',
        }, fence)
        if (stored) return
      }
      objectURL = URL.createObjectURL(new Blob([Uint8Array.from(atob(image.dataBase64), ch => ch.charCodeAt(0))], { type: image.mediaType }))
      setFullUrl(objectURL)
    }).catch(caught => {
      if (controller.signal.aborted) return
      if (isTeamWorldAccessDenied(caught)) {
        setRevoked(true)
        setFullUrl('')
        setError(true)
        invalidateWorldImages([imageRef])
        return
      }
      setError(true)
    })
    return () => { controller.abort(); stop(); if (objectURL) URL.revokeObjectURL(objectURL) }
  }, [imageRef, visible, large, scope, cacheKey, cachedThumb !== undefined, revoked])
  const displayUrl = revoked ? '' : (large ? (fullUrl || cachedThumb?.src || '') : (cachedThumb?.src || fullUrl))
  return <span ref={node} style={{ display: 'inline-flex', width: large ? zoomed ? '200%' : '100%' : thumbnailSize, height: large ? zoomed ? '200%' : '100%' : thumbnailSize, background: c.subtle, borderRadius: 8, overflow: 'hidden' }}>
    {displayUrl ? <img src={displayUrl} alt={tr('团队内容图片')} style={{ width: '100%', height: '100%', objectFit: large ? 'contain' : 'cover' }} /> : error ? <span>{tr('图片暂不可访问')}</span> : <span role="status" className="arkme-media-shimmer" style={{ width: '100%', height: '100%' }} aria-label={tr('正在读取图片…')} />}
  </span>
}
export function TeamWorldImages({ imageRefs, compact = false }: { imageRefs: readonly string[]; compact?: boolean }) {
  const [selected, select] = useState<number>()
  useEffect(() => {
    if (selected === undefined) return
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); select(undefined) } }
    document.addEventListener('keydown', close, true); return () => document.removeEventListener('keydown', close, true)
  }, [selected])
  useEffect(() => { select(undefined) }, [imageRefs.join('|')])
  return <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: compact ? 0 : 10, flexShrink: 0 }}>
    {imageRefs.slice(0, compact ? 1 : 3).map((ref, index) => <button key={ref} type="button" aria-label={tr('预览图片 {v0}', { v0: index + 1 })} style={{ position: 'relative', display: 'inline-flex', padding: 0, border: 0, borderRadius: 8, background: 'transparent', cursor: 'pointer' }} onClick={() => select(index)}><Image imageRef={ref} thumbnailSize={compact ? 86 : 120} />{compact && imageRefs.length > 1 && <span aria-hidden="true" style={{ position: 'absolute', right: 4, bottom: 4, padding: '2px 4px', borderRadius: 4, background: 'rgba(0,0,0,.55)', color: '#fff', fontSize: 11 }}>+{imageRefs.length - 1}</span>}</button>)}
    {selected !== undefined && <WorldImagePreviewDialog item={{ imageRefs: [...imageRefs], authorName: tr('团队') }} previewIndex={selected} onClose={() => select(undefined)} onSelect={select} renderMedia={(ref, zoomed) => <Image key={ref} imageRef={ref} large zoomed={zoomed} />} />}
  </div>
}
