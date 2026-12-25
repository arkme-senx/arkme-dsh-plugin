// PARITY_SPEC: docs/feature-parity/desktop-restart-instant-restore.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { ArkmeClientError } from '../sdk/index.js'
import { BrowserAvatarPersistentCache } from './avatar-persistent-cache.js'
import type { ArkmeImagePayload } from '../types.js'
import { avatarReferenceDiagnostic, avatarScopeDiagnostic, logArkmeAvatarDiagnostic } from '../avatar-diagnostics.js'
import { callArkme } from './api.js'
import { InMemoryArkmeAvatarImageStore, isImmutableAvatarRef, type ArkmeAvatarImagePort } from './avatar-image-store.js'

const AVATAR_CACHE_PROBE_BATCH_SIZE = 64

type PendingAvatarProbe = {
  readonly imageRef: string
  resolve(payload: ArkmeImagePayload | undefined): void
  reject(error: unknown): void
}

let pendingAvatarProbes: PendingAvatarProbe[] = []
let batchFlushScheduled = false
let batchCacheUnsupported = false

function isBatchCacheableAvatarRef(imageRef: string): boolean {
  return imageRef.startsWith('arkme-profile-image-v1.')
    || imageRef.startsWith('arkme-bot-image-v1.')
    || imageRef.startsWith('arkme-avatar-snapshot-v1.')
}

async function readSingleCachedAvatar(imageRef: string): Promise<ArkmeImagePayload | undefined> {
  try { return await callArkme<ArkmeImagePayload>('image.read', { imageRef, cacheOnly: true, ...(isBatchCacheableAvatarRef(imageRef) ? { thumbnail: true } : {}) }) }
  catch (error) {
    if (error instanceof ArkmeClientError && error.body.code === 'image-cache-miss') return undefined
    throw error
  }
}

async function flushAvatarCacheProbes(): Promise<void> {
  batchFlushScheduled = false
  const batch = pendingAvatarProbes
  pendingAvatarProbes = []
  if (batch.length === 0) return
  for (let offset = 0; offset < batch.length; offset += AVATAR_CACHE_PROBE_BATCH_SIZE) {
    const slice = batch.slice(offset, offset + AVATAR_CACHE_PROBE_BATCH_SIZE)
    if (batchCacheUnsupported) {
      await Promise.all(slice.map(async item => {
        try { item.resolve(await readSingleCachedAvatar(item.imageRef)) }
        catch (error) { item.reject(error) }
      }))
      continue
    }
    try {
      const result = await callArkme<Array<ArkmeImagePayload | null>>('image.cache.batch', {
        imageRefs: slice.map(item => item.imageRef),
        thumbnail: true,
      })
      if (!Array.isArray(result)) {
        // Fallback cleanly when running under legacy/mocked transports without batch support.
        await Promise.all(slice.map(async item => {
          try { item.resolve(await readSingleCachedAvatar(item.imageRef)) }
          catch (error) { item.reject(error) }
        }))
        continue
      }
      for (let index = 0; index < slice.length; index += 1) {
        const hit = result[index]
        slice[index]!.resolve(hit && typeof hit.mediaType === 'string' && typeof hit.dataBase64 === 'string' ? hit : undefined)
      }
    } catch (error) {
      if (error instanceof ArkmeClientError && error.body.code === 'operation-unsupported') {
        batchCacheUnsupported = true
        await Promise.all(slice.map(async item => {
          try { item.resolve(await readSingleCachedAvatar(item.imageRef)) }
          catch (fallbackError) { item.reject(fallbackError) }
        }))
        continue
      }
      for (const item of slice) item.reject(error)
    }
  }
}

function probeCachedAvatar(imageRef: string): Promise<ArkmeImagePayload | undefined> {
  if (!isBatchCacheableAvatarRef(imageRef) || batchCacheUnsupported) {
    return readSingleCachedAvatar(imageRef)
  }
  return new Promise<ArkmeImagePayload | undefined>((resolve, reject) => {
    pendingAvatarProbes.push({ imageRef, resolve, reject })
    if (!batchFlushScheduled) {
      batchFlushScheduled = true
      queueMicrotask(() => { void flushAvatarCacheProbes() })
    }
  })
}

export const arkmeAvatarImages: ArkmeAvatarImagePort = new InMemoryArkmeAvatarImageStore({
  persistentCache: new BrowserAvatarPersistentCache(),
  cacheProbeConcurrency: AVATAR_CACHE_PROBE_BATCH_SIZE,
  canProbeCache: imageRef => isImmutableAvatarRef(imageRef) || isBatchCacheableAvatarRef(imageRef),
  cachedReader: probeCachedAvatar,
  failureBackoffMs: [5_000, 15_000, 30_000, 60_000],
  reader: async (imageRef, refresh) => await callArkme<ArkmeImagePayload>('image.read', { imageRef, ...(refresh ? { refresh } : {}) }, undefined, { priority: 'background', avatarDownload: true }),
  invalidateOnError: error => error instanceof ArkmeClientError && [
    'image-ref-unavailable', 'image-ref-invalid', 'image-account-changed',
  ].includes(error.body.code),
  onLoadFailure: ({ imageRef, scopeKey, error, ...context }) => {
    logArkmeAvatarDiagnostic('image_load_failed', {
      ...avatarScopeDiagnostic(scopeKey), ...avatarReferenceDiagnostic(imageRef), ...context,
    }, error)
  },
})
