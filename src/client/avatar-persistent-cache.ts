import { isImmutableAvatarRef, type ArkmeAvatarImagePayload, type ArkmeAvatarPersistentCache } from './avatar-image-store.js'

const DEFAULT_CACHE_NAME = 'arkme-immutable-avatars-v1'
const DEFAULT_MAX_ENTRIES = 64
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024
const MAX_BASE64_LENGTH = Math.ceil(8 * 1024 * 1024 / 3) * 4

export interface BrowserAvatarPersistentCacheOptions {
  readonly cacheName?: string
  readonly maxEntries?: number
  readonly maxBytes?: number
  readonly canPersistKey?: (ref: string) => boolean
  readonly decode?: (payload: ArkmeAvatarImagePayload) => Promise<boolean>
}

function validPayload(value: unknown): value is ArkmeAvatarImagePayload {
  if (typeof value !== 'object' || value === null) return false
  const payload = value as Partial<ArkmeAvatarImagePayload>
  return typeof payload.mediaType === 'string' && /^image\/(png|jpeg|webp|gif|avif)$/.test(payload.mediaType)
    && typeof payload.dataBase64 === 'string' && payload.dataBase64.length > 0
    && payload.dataBase64.length <= MAX_BASE64_LENGTH && payload.dataBase64.length % 4 === 0
    && !/[^A-Za-z0-9+/]/.test(payload.dataBase64.replace(/={1,2}$/, ''))
}

/** Validate browser-persisted bytes too: base64 syntax is not image validity. */
export async function decodableAvatar(payload: ArkmeAvatarImagePayload): Promise<boolean> {
  try {
    const bytes = Uint8Array.from(atob(payload.dataBase64), character => character.charCodeAt(0))
    const blob = new Blob([bytes], { type: payload.mediaType })
    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(blob)
      bitmap.close()
      return true
    }
    if (typeof Image === 'undefined') return false
    const url = URL.createObjectURL(blob)
    try {
      return await new Promise<boolean>(resolve => {
        const image = new Image()
        image.onload = () => resolve(image.naturalWidth > 0 && image.naturalHeight > 0)
        image.onerror = () => resolve(false)
        image.src = url
      })
    } finally { URL.revokeObjectURL(url) }
  } catch { return false }
}

/** Browser bytes survive reloads. Host remains the authenticated source on misses.
 * No TTL for immutable refs; quota eviction and clearing site data are cache misses.
 * Synthetic keys are never fetched and include the environment/account scope.
 */
export class BrowserAvatarPersistentCache implements ArkmeAvatarPersistentCache {
  private readonly cacheName: string
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly canPersistKey: (ref: string) => boolean
  private readonly decode: (payload: ArkmeAvatarImagePayload) => Promise<boolean>

  constructor(decodeOrOptions?: ((payload: ArkmeAvatarImagePayload) => Promise<boolean>) | BrowserAvatarPersistentCacheOptions) {
    if (typeof decodeOrOptions === 'function') {
      this.cacheName = DEFAULT_CACHE_NAME
      this.maxEntries = DEFAULT_MAX_ENTRIES
      this.maxBytes = DEFAULT_MAX_BYTES
      this.canPersistKey = isImmutableAvatarRef
      this.decode = decodeOrOptions
    } else {
      this.cacheName = decodeOrOptions?.cacheName ?? DEFAULT_CACHE_NAME
      this.maxEntries = decodeOrOptions?.maxEntries ?? DEFAULT_MAX_ENTRIES
      this.maxBytes = decodeOrOptions?.maxBytes ?? DEFAULT_MAX_BYTES
      this.canPersistKey = decodeOrOptions?.canPersistKey ?? isImmutableAvatarRef
      this.decode = decodeOrOptions?.decode ?? decodableAvatar
    }
  }

  private writes: Promise<void> = Promise.resolve()

  private key(scope: string, ref: string): string | undefined {
    try {
      // Accessing the CacheStorage getter itself can throw in restricted contexts.
      if (!scope.trim() || !this.canPersistKey(ref) || typeof globalThis.caches === 'undefined'
        || typeof globalThis.location === 'undefined') return undefined
      return new URL(`/arkme-self/avatar-cache/v1/${encodeURIComponent(scope)}/${encodeURIComponent(ref)}`, globalThis.location.origin).href
    } catch { return undefined }
  }

  async read(scope: string, ref: string): Promise<ArkmeAvatarImagePayload | undefined> {
    const key = this.key(scope, ref)
    if (key === undefined) return undefined
    try {
      const cache = await caches.open(this.cacheName)
      const response = await cache.match(key)
      if (response === undefined) return undefined
      const payload: unknown = await response.json().catch(() => undefined)
      if (validPayload(payload) && await this.decode(payload)) return payload
      await cache.delete(key)
    } catch { /* Restricted storage falls back to the Host. */ }
    return undefined
  }

  write(scope: string, ref: string, payload: ArkmeAvatarImagePayload): Promise<void> {
    const key = this.key(scope, ref)
    if (key === undefined || !validPayload(payload)) return Promise.resolve()
    const operation = this.writes.then(async () => {
      if (!await this.decode(payload)) return
      const cache = await caches.open(this.cacheName)
      const body = JSON.stringify(payload)
      // Evict before writing so a full cache can still accept a new avatar.
      const keys = (await cache.keys()).filter(request => request.url !== key)
      const sizes = await Promise.all(keys.map(async request => Number((await cache.match(request))?.headers.get('Content-Length')) || 0))
      let bytes = sizes.reduce((sum, size) => sum + size, 0) + body.length
      let count = keys.length + 1
      for (let index = 0; index < keys.length && (count > this.maxEntries || bytes > this.maxBytes); index++) {
        await cache.delete(keys[index]!)
        bytes -= sizes[index]!
        count -= 1
      }
      await cache.put(key, new Response(body, { headers: {
        'Content-Type': 'application/json', 'Content-Length': String(body.length),
      } }))
    })
    this.writes = operation.catch(() => undefined)
    return this.writes
  }

  async clearScope(scope: string): Promise<void> {
    try {
      if (!scope.trim() || typeof globalThis.caches === 'undefined' || typeof globalThis.location === 'undefined') return
      const prefix = new URL(`/arkme-self/avatar-cache/v1/${encodeURIComponent(scope)}/`, globalThis.location.origin).href
      const cache = await caches.open(this.cacheName)
      const keys = await cache.keys()
      await Promise.all(keys.filter(request => request.url.startsWith(prefix)).map(request => cache.delete(request)))
    } catch { /* Restricted storage falls back safely. */ }
  }
}
