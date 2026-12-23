// PARITY_SPEC: docs/feature-parity/team-channel-avatar-cache.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import type { ArkmeAvatarImagePort } from './avatar-image-store.js'
import { useCallback, useEffect, useState, useSyncExternalStore, type RefObject } from 'react'
import { ArkmeClientError } from '../sdk/index.js'
import { arkmeAvatarImages } from './avatar-image-runtime.js'

const TRANSIENT_RETRY_DELAYS_MS = [2_000, 6_000] as const
const PERMANENT_AVATAR_ERROR_CODES = new Set([
  'team-reference-invalid',
  'team-not_accessible',
  'team-account-changed',
  'image-ref-unavailable',
  'image-ref-invalid',
  'image-account-changed',
])

function isPermanentAvatarLoadError(error: unknown): boolean {
  if (error instanceof ArkmeClientError) {
    if (PERMANENT_AVATAR_ERROR_CODES.has(error.body.code)) return true
    if (error.body.retryable === false) return true
  }
  return false
}

/** React adapter for one opaque avatar ref; cache and subscription policy stay in the image Port. */
export function useArkmeAvatarImage(imageRef: string | undefined, element?: RefObject<Element>, options?: { store?: ArkmeAvatarImagePort | undefined; cacheKey?: string | undefined }): string | undefined {
  const store = options?.store ?? arkmeAvatarImages
  const [visible, setVisible] = useState(false)
  const deferred = element !== undefined && typeof globalThis.IntersectionObserver === 'function'
  useEffect(() => {
    const target = element?.current
    if (!target || !deferred) return
    const fallback = globalThis.setTimeout(() => setVisible(true), 250)
    const observer = new IntersectionObserver(entries => {
      globalThis.clearTimeout(fallback)
      setVisible(entries.some(entry => entry.isIntersecting))
    }, { rootMargin: '160px 0px' })
    observer.observe(target)
    return () => { globalThis.clearTimeout(fallback); observer.disconnect() }
  }, [element, deferred])
  // Always read/subscribe to already-warm RAM bytes on frame 0 even while lazy visibility is pending,
  // avoiding a gray placeholder flash on cached avatars; only defer initiating loads until visible.
  const rawRef = imageRef?.trim() ?? ''
  const cacheKey = rawRef ? options?.cacheKey?.trim() || rawRef : ''
  const shouldLoad = rawRef !== '' && (!deferred || visible)
  const subscribe = useCallback((listener: () => void) => cacheKey === ''
    ? () => undefined
    : store.subscribe(cacheKey, () => { listener() }), [cacheKey, store])
  const getSnapshot = useCallback(() => cacheKey === ''
    ? undefined
    : store.current(cacheKey), [cacheKey, store])
  const imageUrl = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  useEffect(() => {
    if (!shouldLoad) return
    let active = true
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const attemptLoad = (attempt: number) => {
      if (!active) return
      void store.load(rawRef, cacheKey).catch(error => {
        if (!active || isPermanentAvatarLoadError(error)) return
        if (store.current(cacheKey) !== undefined) return
        const delayMs = TRANSIENT_RETRY_DELAYS_MS[attempt]
        if (delayMs === undefined) return
        retryTimer = globalThis.setTimeout(() => {
          retryTimer = undefined
          if (!active || store.current(cacheKey) !== undefined) return
          attemptLoad(attempt + 1)
        }, delayMs)
      })
    }
    attemptLoad(0)
    return () => {
      active = false
      if (retryTimer !== undefined) globalThis.clearTimeout(retryTimer)
    }
  }, [shouldLoad, rawRef, cacheKey, store])

  return imageUrl
}
