export interface ArkmeAvatarImagePayload {
  mediaType: string
  dataBase64: string
}

export interface ArkmeAvatarImageSnapshot {
  cacheKey: string
  reference: string
  value: string
  expiresAtMillis: number
}

export type ArkmeAvatarImageListener = (imageDataUrl: string | undefined) => void

export const ARKME_AVATAR_LOAD_BACKOFF_CODE = 'image-load-backoff'

export interface ArkmeAvatarImagePort {
  activateScope(scopeKey: string | undefined): void
  clearScope?(scopeKey: string): void
  current(imageRef: string): string | undefined
  /** Return the active failure cooldown deadline when this store owns backoff for imageRef. */
  failureBackoffUntil?(imageRef: string): number | undefined
  /** The grant may rotate while the account-scoped display identity stays stable. */
  load(imageRef: string, cacheKey?: string): Promise<string>
  subscribe(imageRef: string, listener: ArkmeAvatarImageListener): () => void
  revalidateActive(imageRefs?: readonly string[]): Promise<void>
  /** Reload active subscribed refs through local cache probes first without forcing upstream refresh. */
  syncActiveFromCache?(imageRefs: readonly string[]): Promise<void>
  /** Synchronously hydrate pre-validated local cache payloads (e.g. startup bootstrap) before first paint. */
  hydrateFromCache?(scopeKey: string, images: ReadonlyArray<{ imageRef: string; payload: ArkmeAvatarImagePayload }>): number
  snapshot?(scopeKey: string, imageRefs: readonly string[]): ArkmeAvatarImageSnapshot[]
  restore?(scopeKey: string, images: readonly ArkmeAvatarImageSnapshot[]): void
}

export interface ArkmeAvatarPersistentCache {
  read(scope: string, imageRef: string): Promise<ArkmeAvatarImagePayload | undefined>
  write(scope: string, imageRef: string, payload: ArkmeAvatarImagePayload): Promise<void>
  clearScope?(scope: string): Promise<void>
}

/** These references identify immutable bytes, unlike mutable profile references. */
export function isImmutableAvatarRef(ref: string): boolean {
  return /^team_avatar_asset:\/\/[A-Fa-f0-9]{64}$/.test(ref)
    || /^file_asset:\/\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(ref)
    || /^arkme-self-role-image-v1\.[A-Za-z0-9_-]+$/.test(ref)
    || ref.startsWith('arkme-avatar-snapshot-v1.')
}

interface AvatarImageEntry {
  reference: string
  expiresAtMillis: number
  pending: Promise<string> | undefined
  pendingReference?: string | undefined
  value?: string
}

interface AvatarFailureBackoff {
  reference: string
  failedReferences: Set<string>
  consecutiveFailures: number
  retryAfterMillis: number
  lastError: unknown
  permanent: boolean
  timer: ReturnType<typeof setTimeout> | undefined
}

const PERMANENT_BACKOFF_ERROR_CODES = new Set([
  'team-reference-invalid',
  'team-not_accessible',
  'team-account-changed',
  'image-ref-unavailable',
  'image-ref-invalid',
  'image-account-changed',
])

function isPermanentAvatarBackoffFailure(error: unknown, invalidateOnError?: (error: unknown) => boolean): boolean {
  if (invalidateOnError?.(error)) return true
  if (!error || typeof error !== 'object') return false
  const body = (error as { body?: unknown }).body
  if (!body || typeof body !== 'object') return false
  const { code, retryable } = body as { code?: unknown; retryable?: unknown }
  if (typeof code === 'string' && PERMANENT_BACKOFF_ERROR_CODES.has(code)) return true
  return retryable === false
}

function createAvatarBackoffError(cause: unknown, retryAfterMillis: number): Error {
  const error = new Error('Avatar image load is in failure backoff', { cause })
  return Object.assign(error, {
    body: {
      code: ARKME_AVATAR_LOAD_BACKOFF_CODE,
      message: '头像加载冷却中，稍后重试',
      retryable: false,
    },
    retryAfterMillis,
  })
}

export function isArkmeAvatarBackoffError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const body = (error as { body?: unknown }).body
  return Boolean(body && typeof body === 'object' && (body as { code?: unknown }).code === ARKME_AVATAR_LOAD_BACKOFF_CODE)
}

interface InMemoryArkmeAvatarImageStoreOptions {
  reader: (imageRef: string, refresh?: true) => Promise<ArkmeAvatarImagePayload>
  invalidateOnError?: (error: unknown) => boolean
  /** Bounded exponential failure backoff steps (ms). Empty by default for isolated unit tests. */
  failureBackoffMs?: readonly number[]
  shouldBackoffError?: (error: unknown) => boolean
  onLoadFailure?: (failure: {
    imageRef: string
    scopeKey: string | undefined
    trigger: 'load' | 'revalidate'
    hasCachedImage: boolean
    durationMillis: number
    error: unknown
  }) => void
  cachedReader?: (imageRef: string, cacheKey: string) => Promise<ArkmeAvatarImagePayload | undefined>
  canProbeCache?: (imageRef: string) => boolean
  cacheProbeConcurrency?: number
  warmReader?: (imageRef: string, cacheKey: string) => Promise<ArkmeAvatarImagePayload | undefined>
  persistentCache?: ArkmeAvatarPersistentCache
  canPersistCacheKey?: (cacheKey: string, imageRef: string) => boolean
  now?: () => number
  ttlMillis?: number
  jitterMillis?: number | (() => number)
  concurrency?: number
}

const DEFAULT_TTL_MILLIS = 10 * 60 * 1000
const DEFAULT_JITTER_MILLIS = 2 * 60 * 1000
// Leave capacity for interactive Host calls on HTTP/1.1 origins.
const DEFAULT_CONCURRENCY = 3
const IMMUTABLE_CONCURRENCY = 2
const MAX_RETAINED_AVATARS = 256
const MAX_QUEUED_AVATARS = 512
const AVATAR_IMAGE_SCOPE_CHANGED = 'Avatar image scope changed'

export class InMemoryArkmeAvatarImageStore implements ArkmeAvatarImagePort {
  private readonly entries = new Map<string, AvatarImageEntry>()
  private readonly failureBackoffs = new Map<string, AvatarFailureBackoff>()
  private readonly listeners = new Map<string, Set<ArkmeAvatarImageListener>>()
  private readonly queue: Array<{ lane: 'probe' | 'warm' | 'immutable' | 'remote'; start(): void }> = []
  private readonly now: () => number
  private readonly ttlMillis: number
  private readonly jitterMillis: () => number
  private readonly concurrency: number
  private readonly failureBackoffMs: readonly number[]
  private activeDownloads = 0
  private activeImmutableReads = 0
  private activeCacheProbes = 0
  private generation = 0
  private scopeKey: string | undefined

  constructor(private readonly options: InMemoryArkmeAvatarImageStoreOptions) {
    this.now = options.now ?? Date.now
    this.ttlMillis = options.ttlMillis ?? DEFAULT_TTL_MILLIS
    this.concurrency = Math.max(1, Math.trunc(options.concurrency ?? DEFAULT_CONCURRENCY))
    this.failureBackoffMs = (options.failureBackoffMs ?? [])
      .filter(step => Number.isFinite(step) && step > 0)
      .map(step => Math.trunc(step))
    const jitterMillis = options.jitterMillis ?? DEFAULT_JITTER_MILLIS
    this.jitterMillis = typeof jitterMillis === 'function'
      ? jitterMillis
      : () => Math.floor(Math.random() * jitterMillis)
  }

  activateScope(scopeKey: string | undefined): void {
    const normalizedScopeKey = scopeKey?.trim() || undefined
    if (normalizedScopeKey === this.scopeKey) return
    this.scopeKey = normalizedScopeKey
    this.generation += 1
    this.entries.clear()
    this.clearAllFailureBackoffs()
    for (const listeners of this.listeners.values()) {
      for (const listener of listeners) listener(undefined)
    }
    if (normalizedScopeKey !== undefined) void this.revalidateActive()
  }

  clearScope(scopeKey: string): void {
    const normalizedScopeKey = scopeKey.trim()
    if (!normalizedScopeKey) return
    void this.options.persistentCache?.clearScope?.(normalizedScopeKey).catch(() => undefined)
    if (normalizedScopeKey !== this.scopeKey) return
    this.scopeKey = undefined
    this.generation += 1
    this.entries.clear()
    this.clearAllFailureBackoffs()
    for (const listeners of this.listeners.values()) {
      for (const listener of listeners) listener(undefined)
    }
  }

  current(imageRef: string): string | undefined {
    return this.entries.get(imageRef)?.value
  }

  failureBackoffUntil(imageRef: string): number | undefined {
    const backoff = this.failureBackoffs.get(imageRef)
    if (backoff === undefined) return undefined
    return backoff.retryAfterMillis > this.now() ? backoff.retryAfterMillis : undefined
  }

  /** Copy already-resolved bytes only. Never turn opening a window into an image download. */
  snapshot(scopeKey: string, imageRefs: readonly string[]): ArkmeAvatarImageSnapshot[] {
    if (!scopeKey || scopeKey !== this.scopeKey) return []
    const refs = new Set(imageRefs.filter(Boolean))
    const result: ArkmeAvatarImageSnapshot[] = []
    let bytes = 0
    for (const [cacheKey, entry] of this.entries) {
      if (!refs.has(cacheKey) && !refs.has(entry.reference) || !entry.value) continue
      const image = {cacheKey, reference: entry.reference, value: entry.value, expiresAtMillis: entry.expiresAtMillis}
      const size = new TextEncoder().encode(JSON.stringify(image)).byteLength
      if (size > 128 * 1024 || bytes + size > 768 * 1024) continue
      result.push(image); bytes += size
      if (result.length >= 64) break
    }
    return result
  }

  restore(scopeKey: string, images: readonly ArkmeAvatarImageSnapshot[]): void {
    if (!scopeKey || scopeKey !== this.scopeKey || !Array.isArray(images)) return
    let bytes = 0
    for (const image of images.slice(0, 64)) {
      if (!image || typeof image.cacheKey !== 'string' || !image.cacheKey || image.cacheKey.length > 16384
        || typeof image.reference !== 'string' || !image.reference || image.reference.length > 16384
        || typeof image.value !== 'string' || image.value.length > 128 * 1024
        || !/^data:image\/(?:png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/]+={0,2}$/.test(image.value)
        || !Number.isFinite(image.expiresAtMillis)) continue
      bytes += new TextEncoder().encode(JSON.stringify(image)).byteLength
      if (bytes > 768 * 1024) break
      const existing = this.entries.get(image.cacheKey)
      if (existing?.value !== undefined) continue
      const entry: AvatarImageEntry = existing ?? {reference: image.reference, pending: undefined, expiresAtMillis: 0}
      entry.value = image.value
      // Preserve freshness; a transferred stale image remains visible while being revalidated.
      entry.expiresAtMillis = Math.min(image.expiresAtMillis, this.now() + this.ttlMillis)
      this.entries.set(image.cacheKey, entry)
      this.clearFailureBackoff(image.cacheKey)
      this.notify(image.cacheKey, image.value)
    }
    this.pruneCache()
  }

  hydrateFromCache(scopeKey: string, images: ReadonlyArray<{ imageRef: string; payload: ArkmeAvatarImagePayload }>): number {
    if (!scopeKey || scopeKey !== this.scopeKey || !Array.isArray(images)) return 0
    let hydrated = 0
    let totalChars = 0
    for (const item of images.slice(0, MAX_RETAINED_AVATARS)) {
      if (!item || typeof item.imageRef !== 'string') continue
      const ref = item.imageRef.trim()
      const payload = item.payload
      if (ref === '' || ref.length > 16_384 || !payload
        || typeof payload.mediaType !== 'string' || !/^image\/(?:png|jpeg|webp|gif|avif)$/.test(payload.mediaType)
        || typeof payload.dataBase64 !== 'string' || payload.dataBase64.length === 0 || payload.dataBase64.length > 512 * 1024) {
        continue
      }
      totalChars += payload.dataBase64.length
      if (totalChars > 2 * 1024 * 1024) break
      const existing = this.entries.get(ref)
      if (existing?.value !== undefined) continue
      const value = `data:${payload.mediaType};base64,${payload.dataBase64}`
      const entry: AvatarImageEntry = existing ?? { reference: ref, pending: undefined, expiresAtMillis: 0 }
      entry.value = value
      entry.expiresAtMillis = this.now() + this.ttlMillis + Math.max(0, this.jitterMillis())
      this.entries.set(ref, entry)
      this.clearFailureBackoff(ref)
      this.notify(ref, value)
      hydrated += 1
    }
    this.pruneCache()
    return hydrated
  }

  load(imageRef: string, cacheKey = imageRef): Promise<string> {
    return this.loadInternal(cacheKey, false, imageRef)
  }

  async warmFromDisk(scopeKey: string, imageRef: string, cacheKey: string): Promise<void> {
    if (scopeKey !== this.scopeKey || this.entries.has(cacheKey) || !this.options.warmReader) return
    const generation = this.generation
    const payload = await this.schedule('warm', async () => {
      if (generation !== this.generation || this.entries.has(cacheKey)) return undefined
      return await this.options.warmReader?.(imageRef, cacheKey)
    }).catch(() => undefined)
    if (!payload || generation !== this.generation || this.entries.has(cacheKey)) return
    const value = `data:${payload.mediaType};base64,${payload.dataBase64}`
    this.entries.set(cacheKey, { reference: imageRef, value, pending: undefined, expiresAtMillis: this.now() + this.ttlMillis })
    this.clearFailureBackoff(cacheKey)
    this.pruneCache()
    this.notify(cacheKey, value)
  }

  subscribe(imageRef: string, listener: ArkmeAvatarImageListener): () => void {
    let listeners = this.listeners.get(imageRef)
    if (listeners === undefined) {
      listeners = new Set()
      this.listeners.set(imageRef, listeners)
    }
    listeners.add(listener)
    const backoff = this.failureBackoffs.get(imageRef)
    if (backoff !== undefined) this.scheduleBackoffRecovery(imageRef, backoff)
    return () => {
      listeners?.delete(listener)
      if (listeners?.size === 0) {
        this.listeners.delete(imageRef)
        const pendingBackoff = this.failureBackoffs.get(imageRef)
        if (pendingBackoff?.timer !== undefined) {
          clearTimeout(pendingBackoff.timer)
          pendingBackoff.timer = undefined
        }
      }
      this.pruneCache()
    }
  }

  async revalidateActive(imageRefs?: readonly string[]): Promise<void> {
    const activeRefs = [...this.listeners.entries()]
      .filter(([imageRef, listeners]) => listeners.size > 0 && (imageRefs === undefined || imageRefs.includes(imageRef)))
      .map(([imageRef]) => imageRef)
    await Promise.allSettled(activeRefs.map(async imageRef => await this.loadInternal(imageRef, true, undefined, imageRefs !== undefined)))
  }

  async syncActiveFromCache(imageRefs: readonly string[]): Promise<void> {
    if (imageRefs.length === 0) return
    const targetSet = new Set(imageRefs)
    const activeRefs = [...this.listeners.entries()]
      .filter(([imageRef, listeners]) => listeners.size > 0 && targetSet.has(imageRef))
      .map(([imageRef]) => imageRef)
    await Promise.allSettled(activeRefs.map(async imageRef => await this.loadInternal(imageRef, true, undefined, false)))
  }

  private loadInternal(imageRef: string, force: boolean, reference?: string, refresh = false): Promise<string> {
    const existing = this.entries.get(imageRef)
    const storedBackoff = this.failureBackoffs.get(imageRef)
    if (existing && reference !== undefined) existing.reference = reference
    if (storedBackoff && reference !== undefined) {
      storedBackoff.reference = reference
    }
    if (existing?.pending !== undefined) {
      const pendingRef = existing.pendingReference
      if (reference !== undefined && pendingRef !== undefined && reference !== pendingRef) {
        const pendingGeneration = this.generation
        return existing.pending.catch(error => {
          if (
            pendingGeneration === this.generation
            && isPermanentAvatarBackoffFailure(error, this.options.invalidateOnError)
          ) {
            const nextReference = this.entries.get(imageRef)?.reference ?? existing.reference
            if (nextReference !== pendingRef) {
              return this.loadInternal(imageRef, force, nextReference, refresh)
            }
          }
          throw error
        })
      }
      return existing.pending
    }
    if (!force && existing?.value !== undefined && existing.expiresAtMillis > this.now()) {
      return Promise.resolve(existing.value)
    }
    if (refresh) {
      this.clearFailureBackoff(imageRef)
    }

    const generation = this.generation
    const scopeKey = this.scopeKey
    const startedAtMillis = this.now()
    const activeBackoff = this.failureBackoffs.get(imageRef)
    const resolvedReference = reference ?? existing?.reference ?? activeBackoff?.reference ?? imageRef
    const entry = existing ?? { reference: resolvedReference, expiresAtMillis: 0, pending: undefined }
    const requestReference = entry.reference
    const immutable = isImmutableAvatarRef(imageRef)
    const readRemote = () => {
      if (!refresh) {
        const backoff = this.failureBackoffs.get(imageRef)
        const supersededPermanent = backoff?.permanent === true && !backoff.failedReferences.has(requestReference)
        if (backoff !== undefined && !supersededPermanent && backoff.retryAfterMillis > this.now()) {
          backoff.reference = entry.reference
          this.scheduleBackoffRecovery(imageRef, backoff)
          return Promise.reject(createAvatarBackoffError(backoff.lastError, backoff.retryAfterMillis))
        }
      }
      return this.schedule(immutable ? 'immutable' : 'remote', async () => {
        if (generation !== this.generation) throw new Error(AVATAR_IMAGE_SCOPE_CHANGED)
        return refresh && !immutable ? await this.options.reader(requestReference, true) : await this.options.reader(requestReference)
      })
    }
    const canPersist = this.options.canPersistCacheKey
      ? this.options.canPersistCacheKey(imageRef, entry.reference)
      : immutable
    const persistent = scopeKey !== undefined && canPersist ? this.options.persistentCache : undefined
    // Disk hits must not wait for remote readers to release the shared permits.
    const probe = !refresh && (this.options.canProbeCache?.(entry.reference) ?? immutable)
      ? this.options.cachedReader : undefined
    const read = persistent === undefined && probe === undefined ? readRemote() : (async () => {
      const cached = await persistent?.read(scopeKey!, imageRef).catch(() => undefined)
      if (generation !== this.generation) throw new Error(AVATAR_IMAGE_SCOPE_CHANGED)
      if (cached !== undefined) {
        if (!immutable && probe !== undefined && scopeKey !== undefined) {
          // Non-immutable browser-cached avatars still ping Host local cache in the background
          // so silent SWR refreshes propagate into RAM and CacheStorage without blocking frame 0.
          void this.schedule('warm', async () => {
            if (generation !== this.generation) return undefined
            return await probe(entry.reference, imageRef)
          }).then(local => {
            if (!local || generation !== this.generation) return
            if (local.dataBase64 === cached.dataBase64 && local.mediaType === cached.mediaType) return
            const updatedValue = `data:${local.mediaType};base64,${local.dataBase64}`
            const current = this.entries.get(imageRef)
            if (current && current.value !== updatedValue) {
              current.value = updatedValue
              current.expiresAtMillis = this.now() + this.ttlMillis + Math.max(0, this.jitterMillis())
              this.notify(imageRef, updatedValue)
            }
            void persistent?.write(scopeKey, imageRef, local).catch(() => undefined)
          }).catch(() => undefined)
        }
        return cached
      }
      const local = probe === undefined ? undefined : await this.schedule('probe', async () => {
        if (generation !== this.generation) throw new Error(AVATAR_IMAGE_SCOPE_CHANGED)
        return await probe(entry.reference, imageRef)
      })
      if (generation !== this.generation) throw new Error(AVATAR_IMAGE_SCOPE_CHANGED)
      const payload = local ?? await readRemote()
      if (generation !== this.generation) throw new Error(AVATAR_IMAGE_SCOPE_CHANGED)
      // Persistence is best effort and must not delay the visible avatar.
      void persistent?.write(scopeKey!, imageRef, payload).catch(() => undefined)
      return payload
    })()
    const pending = read
      .then(payload => {
        if (generation !== this.generation) throw new Error(AVATAR_IMAGE_SCOPE_CHANGED)
        const value = `data:${payload.mediaType};base64,${payload.dataBase64}`
        const previousValue = entry.value
        entry.value = value
        entry.expiresAtMillis = this.now() + this.ttlMillis + Math.max(0, this.jitterMillis())
        entry.pending = undefined
        entry.pendingReference = undefined
        this.entries.delete(imageRef)
        this.entries.set(imageRef, entry)
        this.clearFailureBackoff(imageRef)
        this.pruneCache()
        if (previousValue !== value) this.notify(imageRef, value)
        return value
      })
      .catch(error => {
        if (generation === this.generation && this.entries.get(imageRef) === entry) {
          entry.pending = undefined
          entry.pendingReference = undefined
          const supersededPermanent = entry.reference !== requestReference
            && isPermanentAvatarBackoffFailure(error, this.options.invalidateOnError)
          if (!supersededPermanent && entry.value !== undefined && this.options.invalidateOnError?.(error)) {
            delete entry.value
            this.notify(imageRef, undefined)
          }
          if (entry.value === undefined) this.entries.delete(imageRef)
          if (!isArkmeAvatarBackoffError(error) && !supersededPermanent) {
            this.recordFailureBackoff(imageRef, requestReference, entry.reference, error)
            try {
              this.options.onLoadFailure?.({
                imageRef, scopeKey, error,
                trigger: force ? 'revalidate' : 'load',
                hasCachedImage: entry.value !== undefined,
                durationMillis: Math.max(0, this.now() - startedAtMillis),
              })
            } catch { /* A diagnostic sink must not alter cache behavior or the rejection. */ }
          }
        }
        throw error
      })
    entry.pending = pending
    entry.pendingReference = requestReference
    this.entries.set(imageRef, entry)
    return pending
  }

  private clearFailureBackoff(imageRef: string): void {
    const existing = this.failureBackoffs.get(imageRef)
    if (existing?.timer !== undefined) clearTimeout(existing.timer)
    this.failureBackoffs.delete(imageRef)
  }

  private clearAllFailureBackoffs(): void {
    for (const backoff of this.failureBackoffs.values()) {
      if (backoff.timer !== undefined) clearTimeout(backoff.timer)
    }
    this.failureBackoffs.clear()
  }

  private scheduleBackoffRecovery(imageRef: string, backoff: AvatarFailureBackoff): void {
    if (this.failureBackoffMs.length === 0 || backoff.permanent || backoff.timer !== undefined) return
    if (backoff.consecutiveFailures > this.failureBackoffMs.length) return
    if ((this.listeners.get(imageRef)?.size ?? 0) === 0) return
    const existing = this.entries.get(imageRef)
    if (existing?.value !== undefined || existing?.pending !== undefined) return
    const generation = this.generation
    const delayMs = Math.max(0, backoff.retryAfterMillis - this.now())
    backoff.timer = setTimeout(() => {
      backoff.timer = undefined
      if (generation !== this.generation || this.failureBackoffs.get(imageRef) !== backoff) return
      if ((this.listeners.get(imageRef)?.size ?? 0) === 0) return
      const current = this.entries.get(imageRef)
      if (current?.value !== undefined || current?.pending !== undefined) return
      void this.loadInternal(imageRef, false, backoff.reference).catch(() => undefined)
    }, delayMs)
  }

  private recordFailureBackoff(imageRef: string, failedReference: string, latestReference: string, error: unknown): void {
    if (this.failureBackoffMs.length === 0) return
    if (error instanceof Error && error.message === AVATAR_IMAGE_SCOPE_CHANGED) return
    if (this.options.shouldBackoffError && !this.options.shouldBackoffError(error)) return
    const previous = this.failureBackoffs.get(imageRef)
    if (previous?.timer !== undefined) clearTimeout(previous.timer)
    const consecutiveFailures = (previous?.consecutiveFailures ?? 0) + 1
    const delayMs = this.failureBackoffMs[Math.min(consecutiveFailures - 1, this.failureBackoffMs.length - 1)]!
    const failedReferences = new Set(previous?.failedReferences)
    failedReferences.add(failedReference)
    while (failedReferences.size > 8) {
      const oldestRef = failedReferences.values().next().value
      if (oldestRef === undefined) break
      failedReferences.delete(oldestRef)
    }
    const backoff: AvatarFailureBackoff = {
      reference: latestReference,
      failedReferences,
      consecutiveFailures,
      retryAfterMillis: this.now() + delayMs,
      lastError: error,
      permanent: isPermanentAvatarBackoffFailure(error, this.options.invalidateOnError),
      timer: undefined,
    }
    this.failureBackoffs.delete(imageRef)
    this.failureBackoffs.set(imageRef, backoff)
    while (this.failureBackoffs.size > MAX_RETAINED_AVATARS) {
      const oldest = this.failureBackoffs.keys().next().value
      if (oldest === undefined) break
      this.clearFailureBackoff(oldest)
    }
    if (this.failureBackoffs.get(imageRef) === backoff) {
      this.scheduleBackoffRecovery(imageRef, backoff)
    }
  }

  private pruneCache(): void {
    for (const [ref, entry] of this.entries) {
      if (this.entries.size <= MAX_RETAINED_AVATARS) break
      if (entry.pending === undefined && !this.listeners.has(ref)) this.entries.delete(ref)
    }
  }

  private schedule<T>(lane: 'probe' | 'warm' | 'immutable' | 'remote', load: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.queue.length >= MAX_QUEUED_AVATARS) { reject(new Error('Avatar loading queue is full')); return }
      const job = { lane, start: () => {
        void load().then(resolve, reject).finally(() => {
          if (lane === 'probe' || lane === 'warm') this.activeCacheProbes -= 1
          else if (lane === 'immutable') this.activeImmutableReads -= 1
          else this.activeDownloads -= 1
          this.drainQueue()
        })
      } }
      const firstWarm = lane === 'warm' ? -1 : this.queue.findIndex(queued => queued.lane === 'warm')
      if (firstWarm === -1) this.queue.push(job)
      else this.queue.splice(firstWarm, 0, job)
      this.drainQueue()
    })
  }

  private drainQueue(): void {
    for (;;) {
      // A file-asset Host cache hit must not queue behind slow profile downloads.
      const index = this.queue.findIndex(job => job.lane === 'probe' || job.lane === 'warm'
        ? this.activeCacheProbes < (this.options.cacheProbeConcurrency ?? 1) : job.lane === 'immutable'
        ? this.activeImmutableReads < IMMUTABLE_CONCURRENCY : this.activeDownloads < this.concurrency)
      if (index === -1) return
      const job = this.queue.splice(index, 1)[0]!
      if (job.lane === 'probe' || job.lane === 'warm') this.activeCacheProbes += 1
      else if (job.lane === 'immutable') this.activeImmutableReads += 1
      else this.activeDownloads += 1
      job.start()
    }
  }

  private notify(imageRef: string, value: string | undefined): void {
    for (const listener of this.listeners.get(imageRef) ?? []) listener(value)
  }
}
