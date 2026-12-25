import { forwardRef, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ImgHTMLAttributes, type ReactElement, type Ref } from 'react'
import { isArkmeBrowserHttpOrigin, runArkmeBrowserMediaSlot } from '../sdk/browser-request-admission.js'
import { arkmeAuthStore } from './auth-store.js'

function currentAccountScope(): string | undefined {
  const auth = arkmeAuthStore.getSnapshot().auth
  return auth?.status === 'authenticated' ? `${auth.environment}:${auth.userId}` : undefined
}

const noopSubscribe = () => () => undefined
const clientSnapshot = () => true
const serverSnapshot = () => false

/**
 * Only same-origin Host media proxy routes share the browser HTTP/1.1 connection pool
 * with interactive RPCs and sends. Data/blob URLs and instant disk `/api/files/local`
 * previews stay on the synchronous direct <img> path.
 */
export function isAdmittedBrowserMediaUrl(src: string | undefined): boolean {
  if (!src || src.trim() === '') return false
  if (!isArkmeBrowserHttpOrigin()) return false
  const trimmed = src.trim()
  if (/^(?:data:|blob:|file:)/i.test(trimmed)) return false
  try {
    const resolved = new URL(trimmed, window.location.href)
    if (resolved.origin !== window.location.origin) return false
    if (resolved.pathname.endsWith('/api/files/local')) return false
    return resolved.pathname.endsWith('/api/media') || resolved.pathname.endsWith('/api/team/media')
  } catch {
    return false
  }
}

type MediaImageAttempt = {
  readonly identity: string
  readonly sequence: number
}

type MediaImageCompletion = {
  readonly attempt: MediaImageAttempt
  image?: HTMLImageElement
  finish(): void
}

export interface AdmittedMediaImageProps extends ImgHTMLAttributes<HTMLImageElement> {
  /** Skip viewport IntersectionObserver gating for explicit user-opened single previews while still enforcing the shared slot budget. */
  eagerVisibility?: boolean
  /**
   * `'image'` (default) shares the 2-slot background image lane; `'preview'` uses the shared
   * 4-slot `oss` interactive-read pool so opened full-size previews do not stall behind background thumbnails.
   */
  admissionLane?: 'image' | 'preview'
}

/**
 * Routes same-origin `/api/media` <img> loads through the shared browser loopback
 * admission pool without adding wrapper DOM nodes (an unadmitted <img> omits `src`,
 * issuing zero network requests while remaining directly observable by IntersectionObserver).
 */
export const AdmittedMediaImage = forwardRef<HTMLImageElement, AdmittedMediaImageProps>(function AdmittedMediaImage(
  { src, onLoad, onError, style, loading, eagerVisibility = false, admissionLane = 'image', ...props },
  forwardedRef,
) {
  const isClient = useSyncExternalStore(noopSubscribe, clientSnapshot, serverSnapshot)
  const normalizedSrc = src?.trim() ?? ''
  const shouldAdmit = isClient && isAdmittedBrowserMediaUrl(normalizedSrc)
  const hasObserver = shouldAdmit && !eagerVisibility && typeof IntersectionObserver === 'function'
  const imageNode = useRef<HTMLImageElement | null>(null)
  const [visibleFor, setVisibleFor] = useState<string>()
  const [admitted, setAdmitted] = useState<MediaImageAttempt>()
  const [loaded, setLoaded] = useState<MediaImageAttempt>()
  const [nodeGeneration, setNodeGeneration] = useState(0)
  const sequence = useRef(0)
  const completion = useRef<MediaImageCompletion>()
  const loadedIdentity = useRef<string>()
  const latestOnError = useRef(onError)
  latestOnError.current = onError

  const attach = useCallback((element: HTMLImageElement | null) => {
    imageNode.current = element
    if (element && completion.current) completion.current.image = element
    if (typeof forwardedRef === 'function') forwardedRef(element)
    else if (forwardedRef) forwardedRef.current = element
  }, [forwardedRef])

  useEffect(() => {
    if (!shouldAdmit || !hasObserver) return
    const element = imageNode.current
    if (!element || loaded?.identity === normalizedSrc) return
    let disposed = false
    const observer = new IntersectionObserver(entries => {
      if (disposed || loadedIdentity.current === normalizedSrc) return
      setVisibleFor(entries.some(entry => entry.isIntersecting) ? normalizedSrc : undefined)
    }, { rootMargin: '300px 0px' })
    observer.observe(element)
    return () => {
      disposed = true
      observer.disconnect()
    }
  }, [shouldAdmit, hasObserver, normalizedSrc, loaded, nodeGeneration])

  const isVisible = !hasObserver || visibleFor === normalizedSrc

  useEffect(() => {
    if (!shouldAdmit || !isVisible) return
    const initialScope = currentAccountScope()
    const controller = new AbortController()
    const attempt: MediaImageAttempt = { identity: normalizedSrc, sequence: ++sequence.current }
    let disposed = false
    let ownCompletion: MediaImageCompletion | undefined
    const clear = () => {
      const hadAssignedSrc = ownCompletion?.image?.hasAttribute('src') === true
      ownCompletion?.image?.removeAttribute('src')
      if (completion.current === ownCompletion) completion.current = undefined
      if (loadedIdentity.current === normalizedSrc) loadedIdentity.current = undefined
      setAdmitted(value => (value === attempt ? undefined : value))
      setLoaded(value => (value === attempt ? undefined : value))
      // Replace the DOM node when an in-flight load was cancelled so late browser events cannot settle a later permit.
      if (hadAssignedSrc) setNodeGeneration(value => value + 1)
    }
    const stopAuth = initialScope === undefined
      ? () => undefined
      : arkmeAuthStore.subscribe(() => {
          if (currentAccountScope() !== initialScope) {
            controller.abort()
            clear()
          }
        })
    void runArkmeBrowserMediaSlot(controller.signal, admittedSignal => {
      const effectiveSignal = admittedSignal ?? controller.signal
      effectiveSignal.throwIfAborted()
      if (initialScope !== undefined && currentAccountScope() !== initialScope) {
        throw new DOMException('Account changed', 'AbortError')
      }
      return new Promise<void>((resolve, reject) => {
        const abort = () => {
          clear()
          reject(effectiveSignal.reason)
        }
        const finish = () => {
          effectiveSignal.removeEventListener('abort', abort)
          resolve()
        }
        ownCompletion = { attempt, finish, ...(imageNode.current ? { image: imageNode.current } : {}) }
        completion.current = ownCompletion
        effectiveSignal.addEventListener('abort', abort, { once: true })
        setAdmitted(attempt)
      })
    }, admissionLane).catch(() => {
      if (!disposed && !controller.signal.aborted && (initialScope === undefined || currentAccountScope() === initialScope)) {
        latestOnError.current?.(new Event('error') as never)
      }
    }).finally(() => {
      if (completion.current === ownCompletion) completion.current = undefined
    })
    return () => {
      disposed = true
      controller.abort()
      stopAuth()
      clear()
    }
  }, [shouldAdmit, isVisible, normalizedSrc, admissionLane])

  if (!shouldAdmit) {
    return <img {...props} ref={forwardedRef} src={src} loading={loading} style={style} onLoad={onLoad} onError={onError} />
  }

  const attempt = admitted?.identity === normalizedSrc ? admitted : undefined
  const ready = attempt !== undefined && loaded === attempt
  return <img
    {...props}
    key={nodeGeneration}
    ref={attach}
    {...(attempt === undefined ? {} : { src: normalizedSrc })}
    loading={attempt === undefined ? undefined : 'eager'}
    style={ready ? style : { ...style, visibility: 'hidden' }}
    onLoad={event => {
      const current = completion.current
      if (!attempt || current?.attempt !== attempt) return
      completion.current = undefined
      loadedIdentity.current = normalizedSrc
      current.finish()
      setLoaded(attempt)
      onLoad?.(event)
    }}
    onError={event => {
      const current = completion.current
      if (!attempt || current?.attempt !== attempt) return
      completion.current = undefined
      current.finish()
      onError?.(event)
    }}
  />
})

/**
 * Render an admitted media <img> only for same-origin browser HTTP media URLs; otherwise
 * return a direct <img> element with zero wrapper component fiber (preserving SSR and Node renderer identity).
 */
export function renderAdmittedMediaImage(
  props: AdmittedMediaImageProps & { ref?: Ref<HTMLImageElement> | undefined; key?: string | number | null | undefined },
): ReactElement {
  const { key, eagerVisibility, admissionLane, ...imgProps } = props
  if (!isAdmittedBrowserMediaUrl(imgProps.src)) {
    return <img key={key ?? undefined} {...imgProps} />
  }
  return <AdmittedMediaImage
    key={key ?? undefined}
    {...imgProps}
    {...(eagerVisibility === undefined ? {} : { eagerVisibility })}
    {...(admissionLane === undefined ? {} : { admissionLane })}
  />
}
